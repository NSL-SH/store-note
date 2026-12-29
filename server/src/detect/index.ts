import type { App } from '../context.js'
import { now } from '../db/index.js'
import { logEvent } from '../events.js'
import { GitHubError } from '../github/http.js'
import { getOrigin, type OriginRow } from '../origins/index.js'
import type { CommitRow } from '../intake/record.js'
import { classify, type Classified } from './classify.js'
import { tagOf } from './compose.js'

/** Apps a set of changed paths touches: `<apps_path>/<Name>/…` → Name, and whether its compose moved. */
export function appsTouched(files: string[], appsPath: string): Map<string, { compose: boolean }> {
  const prefix = appsPath.replace(/\/+$/, '') + '/'
  const out = new Map<string, { compose: boolean }>()
  for (const f of files) {
    if (!f.startsWith(prefix)) continue
    const rest = f.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash <= 0) continue
    const name = rest.slice(0, slash)
    const entry = out.get(name) ?? { compose: false }
    if (rest.slice(slash + 1) === 'docker-compose.yml') entry.compose = true
    out.set(name, entry)
  }
  return out
}

const SETTLED: Classified['kind'][] = ['metadata', 'component', 'removed', 'downgrade', 'error']

/**
 * A merge changes an app only where it differs from every parent. Compared with the first alone, a
 * branch that merges `main` into itself "adds" every app `main` got since the branch was cut
 * (445d9c93 on the store: 72 notes for apps that were not new).
 */
export function classifyAgainst(befores: (string | null)[], after: string | null): Classified {
  if (befores.length < 2) return classify(befores[0] ?? null, after)
  if (befores.some((b) => b === after)) {
    return { kind: 'metadata', old_version: null, new_version: null, images: [], reason: 'merge: the app comes unchanged from one of the merged branches' }
  }
  // Both sides changed it: a version one of them already had is not a new one.
  const all = befores.map((b) => classify(b, after))
  return all.find((c) => SETTLED.includes(c.kind)) ?? all.find((c) => c.kind === 'bump') ?? all[0]!
}

export interface DetectResult {
  changes: { app: string; c: Classified; release_id: number | null; note: string }[]
}

/**
 * One commit → its changes, and a release row per `new`/`bump` whose tag does not exist yet
 * (architecture §5.2). Throws a GitHubError on infrastructure trouble; the commit stays `new` and
 * is tried again on the next tick (invariant 5).
 */
export async function detectCommit(app: App, row: CommitRow): Promise<DetectResult> {
  const { db } = app
  const origin = getOrigin(db, row.origin)
  if (!origin) throw new Error(`origin ${row.origin} is not configured`)
  let files: string[] | null = row.files ? (JSON.parse(row.files) as string[]) : null
  // Always read, even when the files are known: only the commit itself lists all its parents.
  const commit = await app.github.commit(origin.repo, row.sha)
  const parents = commit.parents.map((p) => p.sha)
  files = files ?? (commit.files ?? []).flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename]))
  db.prepare('UPDATE commits SET files = ?, parent = ? WHERE id = ?').run(JSON.stringify(files), parents[0] ?? null, row.id)
  const touched = appsTouched(files, origin.apps_path)
  const result: DetectResult = { changes: [] }

  for (const [name, t] of touched) {
    const path = `${origin.apps_path}/${name}/docker-compose.yml`
    let c: Classified
    if (!t.compose) {
      c = { kind: 'metadata', old_version: null, new_version: null, images: [], reason: 'only files beside the compose changed (icon, screenshots, assets)' }
    } else {
      const [after, ...befores] = await Promise.all([row.sha, ...parents].map((ref) => app.github.fileAt(origin.repo, path, ref)))
      c = classifyAgainst(befores, after ?? null)
    }
    let releaseId: number | null = null
    let note = c.reason
    if ((c.kind === 'new' || c.kind === 'bump') && c.new_version) {
      const made = await ensureRelease(app, origin, row, name, c)
      releaseId = made.id
      note = made.note
    }
    result.changes.push({ app: name, c, release_id: releaseId, note })
  }

  const ins = db.prepare('INSERT INTO changes (commit_id, app, kind, old_version, new_version, images_json, reason, release_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  db.transaction(() => {
    db.prepare('DELETE FROM changes WHERE commit_id = ?').run(row.id)
    for (const ch of result.changes) ins.run(row.id, ch.app, ch.c.kind, ch.c.old_version, ch.c.new_version, JSON.stringify(ch.c.images), ch.note, ch.release_id)
    db.prepare("UPDATE commits SET state = 'done', reason = ?, done_at = ? WHERE id = ?").run(summary(result, touched.size), now(), row.id)
  })()
  return result
}

function summary(r: DetectResult, apps: number): string {
  if (!apps) return 'touches no app'
  const releases = r.changes.filter((c) => c.release_id !== null).length
  const kinds = r.changes.map((c) => `${c.app}: ${c.c.kind}`).join(', ')
  return `${releases} release(s); ${kinds}`
}

/** A release row for (origin, tag), unless the tag exists in our records or on GitHub. */
async function ensureRelease(app: App, origin: OriginRow, row: CommitRow, name: string, c: Classified): Promise<{ id: number | null; note: string }> {
  const { db } = app
  const tag = tagOf(name, c.new_version!)
  const mine = db.prepare('SELECT id, state FROM releases WHERE origin = ? AND tag = ?').get(origin.id, tag) as { id: number; state: string } | undefined
  if (mine) return { id: mine.id, note: `${c.reason}; ${tag} is already release #${mine.id} (${mine.state})` }
  if (await app.github.tagExists(origin.repo, tag)) {
    return { id: null, note: `${c.reason}; tag ${tag} already exists on ${origin.repo}: already released, never overwritten (invariant 3)` }
  }
  const t = now()
  const r = db
    .prepare(
      `INSERT INTO releases (origin, app, version, old_version, tag, commit_sha, kind, state, foreground, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .run(origin.id, name, c.new_version, c.old_version, tag, row.sha, c.kind, row.via === 'manual' ? 1 : 0, t, t)
  const id = Number(r.lastInsertRowid)
  logEvent(db, { code: 'RELEASE_QUEUED', subject: `${origin.id}~${name}`, message: `${tag} queued from ${row.sha.slice(0, 7)} (${c.reason})` })
  return { id, note: `${c.reason}; queued as ${tag}` }
}

/** Whether an error is infrastructure (retry the commit) rather than something about the commit. */
export function isInfra(err: unknown): boolean {
  return err instanceof GitHubError && err.infra
}
