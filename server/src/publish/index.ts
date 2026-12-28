import { closeAlert, openAlert } from '../alerts/index.js'
import type { App } from '../context.js'
import { now } from '../db/index.js'
import { logEvent } from '../events.js'
import { latestFacts } from '../gather/index.js'
import { AlreadyReleased, NotOurs, createRelease, deleteRelease, updateRelease } from '../github/releases.js'
import { GitHubError } from '../github/http.js'
import { getOrigin } from '../origins/index.js'
import { ActionError } from '../releases/actions.js'
import { getRelease, setState, type ReleaseRow } from '../releases/index.js'
import { backoffMs } from '../writer/index.js'

/**
 * Publishing (architecture §5.6). Armed: a release that becomes ready is published by the pipeline.
 * Disarmed: it waits in `ready` for a person's *Publish*. Arming publishes only what becomes ready
 * afterwards (`hold`), and an unpublished release is held too, so nothing goes out nobody looked at.
 */

export type PublishResult = { ok: true; release: ReleaseRow } | { ok: false; release: ReleaseRow; error: string }

const tails = new WeakMap<App['db'], Promise<unknown>>()

/**
 * One write to GitHub at a time. A person's *Publish* and the armed stage can want the same release
 * at the same moment, and GitHub does not refuse the second create reliably: two at once made two
 * releases on one tag (0.1.0). Whoever comes second reads the state again and finds it published.
 */
function exclusive<T>(app: App, fn: () => Promise<T>): Promise<T> {
  const run = (tails.get(app.db) ?? Promise.resolve()).then(fn)
  tails.set(app.db, run.catch(() => undefined))
  return run
}

/** Publish or update one ready release now. Never throws for GitHub's answers: the release records them. */
export function publishOne(app: App, id: number, by: string): Promise<PublishResult> {
  return exclusive(app, () => publishLocked(app, id, by))
}

async function publishLocked(app: App, id: number, by: string): Promise<PublishResult> {
  const rel = getRelease(app.db, id)
  if (!rel) throw new ActionError(`no release #${id}`)
  if (rel.state === 'published') return { ok: true, release: rel }
  if (rel.state !== 'ready') throw new ActionError(`${rel.tag} is ${rel.state}, not ready`)
  if (!rel.current_rev) throw new ActionError(`${rel.tag} has no note`)
  const origin = getOrigin(app.db, rel.origin)
  if (!origin) throw new ActionError(`store ${rel.origin} is not configured`)
  if (!app.secrets.githubToken()) {
    openAlert(app.db, 'github.token', 'No GitHub token', 'Set a token with contents: write on the store repository in Settings to publish.')
    return { ok: false, release: rel, error: 'no GitHub token: set one in Settings' }
  }
  const rev = app.db.prepare('SELECT n, body, check_json FROM revisions WHERE release_id = ? AND n = ?').get(id, rel.current_rev) as { n: number; body: string; check_json: string | null }
  if (rev.check_json && !(JSON.parse(rev.check_json) as { ok: boolean }).ok) throw new ActionError(`revision ${rev.n} fails its check`)
  const title = (latestFacts(app, id)?.facts.release.title as string | undefined) ?? `${rel.app} v${rel.version}`
  try {
    const out = rel.github_id ? await updateRelease(app, origin.repo, rel, title, rev.body, rev.n) : await createRelease(app, origin.repo, rel, title, rev.body, rev.n)
    // Edited or regenerated while GitHub answered: keep that state, so the new note goes out next.
    const live = getRelease(app.db, id)!
    const same = live.state === 'ready' && live.current_rev === rev.n
    setState(app.db, id, same ? 'published' : live.state, same ? null : live.reason, { github_id: out.id, url: out.html_url, published_at: rel.published_at ?? out.published_at ?? now(), hold: 0, next_try_at: null })
    closeAlert(app.db, 'github.token', 'a release was published')
    logEvent(app.db, { code: rel.github_id ? 'RELEASE_UPDATED' : 'RELEASE_PUBLISHED', subject: `${rel.origin}~${rel.app}`, message: `${rel.tag} r${rev.n} ${rel.github_id ? 'updated' : 'published'} on ${origin.repo} (${by})`, detail: { url: out.html_url } })
    return { ok: true, release: getRelease(app.db, id)! }
  } catch (err) {
    const msg = (err as Error).message
    if (err instanceof AlreadyReleased) {
      setState(app.db, id, 'already-released', `${msg}: released by someone else, never overwritten`, { url: err.existing?.html_url ?? null, next_try_at: null })
      logEvent(app.db, { level: 'warn', code: 'ALREADY_RELEASED', subject: `${rel.origin}~${rel.app}`, message: msg })
    } else if (err instanceof NotOurs) {
      setState(app.db, id, 'needs-attention', msg, { next_try_at: null })
      logEvent(app.db, { level: 'warn', code: 'RELEASE_NOT_OURS', subject: `${rel.origin}~${rel.app}`, message: `${rel.tag}: ${msg}` })
    } else if (err instanceof GitHubError) {
      if (err.kind === 'auth') openAlert(app.db, 'github.token', 'The GitHub token cannot publish', `${origin.repo}: ${msg}. The token needs contents: write on the store repository.`)
      const n = (app.db.prepare("SELECT COUNT(*) AS n FROM events WHERE code = 'PUBLISH_FAILED' AND subject = ? AND at > ?").get(`${rel.origin}~${rel.app}`, new Date(Date.now() - 86_400_000).toISOString()) as { n: number }).n
      app.db.prepare('UPDATE releases SET reason = ?, next_try_at = ?, updated_at = ? WHERE id = ?').run(`publishing failed, will retry: ${msg}`, new Date(Date.now() + backoffMs(n)).toISOString(), now(), id)
      logEvent(app.db, { level: 'warn', code: 'PUBLISH_FAILED', subject: `${rel.origin}~${rel.app}`, message: `${rel.tag}: ${msg}` })
    } else throw err
    return { ok: false, release: getRelease(app.db, id)!, error: msg }
  }
}

/** The pipeline stage: when armed, publish what became ready since arming. */
export async function publishStage(app: App): Promise<void> {
  if (!app.config.current.publish.armed) return
  const due = app.db
    .prepare("SELECT id FROM releases WHERE state = 'ready' AND hold = 0 AND current_rev IS NOT NULL AND (next_try_at IS NULL OR next_try_at <= ?) ORDER BY foreground DESC, id LIMIT 20")
    .all(new Date().toISOString()) as { id: number }[]
  for (const { id } of due) {
    if (!app.config.current.publish.armed) return
    try {
      await publishOne(app, id, 'auto (armed)')
    } catch (err) {
      // Its state changed while it waited its turn (edited, skipped): not a reason to stop the others.
      if (!(err instanceof ActionError)) throw err
    }
  }
}

/** A person's *Publish* (also while disarmed). */
export async function publishNow(app: App, id: number, by: string): Promise<PublishResult> {
  app.db.prepare('UPDATE releases SET hold = 0, next_try_at = NULL WHERE id = ?').run(id)
  return publishOne(app, id, by)
}

export async function publishAllReady(app: App, by: string): Promise<{ published: number; failed: { tag: string; error: string }[] }> {
  const ids = app.db.prepare("SELECT id FROM releases WHERE state = 'ready' AND current_rev IS NOT NULL ORDER BY id").all() as { id: number }[]
  const failed: { tag: string; error: string }[] = []
  let published = 0
  for (const { id } of ids) {
    try {
      const r = await publishNow(app, id, by)
      if (r.ok) published++
      else failed.push({ tag: r.release.tag, error: r.error })
    } catch (err) {
      failed.push({ tag: String(id), error: (err as Error).message })
    }
  }
  return { published, failed }
}

/** *Unpublish* (a person, typed confirmation): delete the release and its tag; back to ready, held. */
export async function unpublish(app: App, id: number, by: string): Promise<ReleaseRow> {
  const rel = getRelease(app.db, id)
  if (!rel) throw new ActionError(`no release #${id}`)
  if (!rel.github_id && rel.state !== 'published') throw new ActionError(`${rel.tag} is not published`)
  const origin = getOrigin(app.db, rel.origin)
  if (!origin) throw new ActionError(`store ${rel.origin} is not configured`)
  try {
    await exclusive(app, () => deleteRelease(app, origin.repo, rel))
  } catch (err) {
    throw new ActionError((err as Error).message)
  }
  setState(app.db, id, 'ready', `unpublished by ${by}; publish it again when it is right`, { github_id: null, url: null, published_at: null, hold: 1 })
  logEvent(app.db, { level: 'warn', code: 'RELEASE_UNPUBLISHED', subject: `${rel.origin}~${rel.app}`, message: `${rel.tag} deleted from ${origin.repo} with its tag (${by})` })
  return getRelease(app.db, id)!
}

/** Arm or disarm publishing (a person only). Arming holds what is ready now: it never sends a burst. */
export function setArmed(app: App, armed: boolean, by: string): { armed: boolean; held: number } {
  let held = 0
  if (armed && !app.config.current.publish.armed) held = app.db.prepare("UPDATE releases SET hold = 1 WHERE state = 'ready'").run().changes
  app.config.update(['publish'], { armed })
  logEvent(app.db, { level: 'warn', code: armed ? 'PUBLISH_ARMED' : 'PUBLISH_DISARMED', message: `publishing ${armed ? 'armed' : 'disarmed'} by ${by}${held ? `; ${held} release(s) ready before arming wait for Publish` : ''}` })
  app.kick()
  return { armed, held }
}
