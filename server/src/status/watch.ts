import { closeAlert, openAlert } from '../alerts/index.js'
import type { App } from '../context.js'
import { GitHubError, tokenExpiry } from '../github/http.js'

/**
 * What nobody would notice otherwise (architecture §8.4). The pipeline retries infrastructure
 * failures for free and for ever, so nothing it does ends in `needs-attention`: this stage opens an
 * alert once a retry has lasted too long, or when the token is about to stop working.
 */

const HOUR = 3_600_000
/** A retry that lasts longer than this is not an outage that passes. */
const STUCK_MS = 3 * HOUR
const TOKEN_CHECK_MS = HOUR
const TOKEN_WARN_DAYS = 14
/** Alerts about something that happened, not something that is: they close when it stops recurring. */
const PASSING: Record<string, number> = { 'intake.hook-signature': 24 * HOUR, 'intake.history-rewritten': 7 * 24 * HOUR }

const tokenCheckedAt = new WeakMap<App['db'], number>()

/** After the token changed: ask GitHub about it on the next tick. */
export function recheckToken(app: App): void {
  tokenCheckedAt.delete(app.db)
}

export async function watchStage(app: App, at = new Date()): Promise<void> {
  watchReleases(app, at)
  watchCommits(app, at)
  for (const [key, ms] of Object.entries(PASSING)) {
    const old = app.db.prepare('SELECT 1 FROM alerts WHERE key = ? AND closed_at IS NULL AND updated_at < ?').get(key, new Date(at.getTime() - ms).toISOString())
    if (old) closeAlert(app.db, key, 'it did not happen again')
  }
  if (at.getTime() - (tokenCheckedAt.get(app.db) ?? 0) >= TOKEN_CHECK_MS) {
    tokenCheckedAt.set(app.db, at.getTime())
    await checkToken(app)
  }
  watchExpiry(app, at)
}

function toggle(app: App, key: string, title: string | null, detail?: string): void {
  if (title) openAlert(app.db, key, title, detail)
  else closeAlert(app.db, key)
}

const list = (rows: { tag: string; reason: string | null }[]) => rows.map((r) => `${r.tag}: ${r.reason ?? 'no answer'}`).join('\n')

function watchReleases(app: App, at: Date): void {
  const before = new Date(at.getTime() - STUCK_MS).toISOString()
  // Failing since: the first `infra` session after the last one that ended any other way. The states
  // of a running try count too, or the alert would close and reopen at every retry. A write that
  // crashed stays in its state, which nothing picks up again before a restart.
  const stuck = app.db
    .prepare(
      `SELECT r.tag, r.reason FROM releases r
       WHERE (r.state IN ('retry', 'gathering', 'writing', 'checking') AND EXISTS (
                SELECT 1 FROM sessions s WHERE s.release_id = r.id AND s.outcome = 'infra' AND s.started_at < ?
                  AND s.started_at > COALESCE((SELECT MAX(o.started_at) FROM sessions o WHERE o.release_id = r.id AND o.outcome IS NOT NULL AND o.outcome <> 'infra'), '')))
          OR (r.state IN ('gathering', 'writing', 'checking') AND r.updated_at < ?)
       ORDER BY r.id`,
    )
    .all(before, before) as { tag: string; reason: string | null }[]
  toggle(app, 'release.stuck', stuck.length ? `${stuck.length} release(s) cannot be written` : null, `Retried for more than ${STUCK_MS / HOUR} hours.\n${list(stuck)}`)

  // Disarmed or held, a ready note waits for a person by choice: that is not blocked.
  const blocked = app.config.current.publish.armed
    ? (app.db
        .prepare(
          `SELECT r.tag, r.reason FROM releases r JOIN revisions v ON v.release_id = r.id AND v.n = r.current_rev
           WHERE r.state = 'ready' AND r.hold = 0 AND r.reason LIKE 'publishing failed%' AND v.created_at < ? ORDER BY r.id`,
        )
        .all(before) as { tag: string; reason: string | null }[])
    : []
  toggle(app, 'publish.blocked', blocked.length ? `${blocked.length} release(s) cannot be published` : null, list(blocked))
}

function watchCommits(app: App, at: Date): void {
  const row = app.db
    .prepare("SELECT COUNT(*) AS n, MIN(reason) AS reason FROM commits WHERE (state = 'new' AND seen_at < ?) OR (state = 'error' AND done_at > ?)")
    .get(new Date(at.getTime() - STUCK_MS).toISOString(), new Date(at.getTime() - 7 * 24 * HOUR).toISOString()) as { n: number; reason: string | null }
  toggle(app, 'detect.blocked', row.n ? `${row.n} commit(s) could not be read for releases` : null, `${row.reason ?? 'waiting'}\nRun them again from Commits.`)
}

/**
 * Whether GitHub still takes the token on every store. It has its own key: the repository's
 * permissions are the account's, so a good answer does not prove that the token may write, and must
 * not close the `github.token` alert a refused publish opened.
 */
async function checkToken(app: App): Promise<void> {
  if (!app.secrets.githubToken()) {
    toggle(app, 'github.access', app.config.current.publish.armed ? 'Publishing is armed without a GitHub token' : null, 'Set a token in Settings.')
    return
  }
  const bad: string[] = []
  for (const o of app.config.current.origins) {
    try {
      if (!(await app.github.canPush(o.repo))) bad.push(`${o.repo}: the token cannot write to it`)
    } catch (err) {
      if (!(err instanceof GitHubError)) throw err
      if (err.kind === 'auth' || err.kind === 'notfound') bad.push(err.message)
      else return // GitHub is down or out of budget: it says nothing about the token.
    }
  }
  toggle(app, 'github.access', bad.length ? 'GitHub refuses the token' : null, `${bad.join('\n')}\nReplace it in Settings.`)
}

function watchExpiry(app: App, at: Date): void {
  const expires = app.secrets.githubToken() ? tokenExpiry() : undefined
  const soon = !!expires && Date.parse(expires) - at.getTime() < TOKEN_WARN_DAYS * 24 * HOUR
  toggle(app, 'github.token-expiry', soon ? `The GitHub token expires on ${expires.slice(0, 10)}` : null, 'Replace it in Settings before then, or publishing stops.')
}
