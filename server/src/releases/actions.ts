import { checkBody } from '../check/index.js'
import type { App } from '../context.js'
import { now } from '../db/index.js'
import { logEvent } from '../events.js'
import { latestFacts } from '../gather/index.js'
import { getRelease, setState, type ReleaseRow } from './index.js'

/**
 * What a person (UI), the chat or the admin MCP may do to a release (architecture §5.7). One
 * implementation for every surface; the surfaces decide who may call what.
 */

export class ActionError extends Error {}

const IN_FLIGHT = new Set(['gathering', 'writing', 'checking'])

function must(app: App, id: number): ReleaseRow {
  const r = getRelease(app.db, id)
  if (!r) throw new ActionError(`no release #${id}`)
  return r
}

/** New facts (fresh upstream data) and a `regenerate` session, the instruction added to the prompt. */
export function regenerate(app: App, id: number, instruction: string | null, by: string): ReleaseRow {
  const r = must(app, id)
  if (IN_FLIGHT.has(r.state)) throw new ActionError(`${r.tag} is being written right now`)
  if (r.state === 'already-released') throw new ActionError(`${r.tag} was released by someone else: Store Note does not touch it`)
  setState(app.db, id, 'pending', `regenerate asked by ${by}`, { attempts: 0, next_try_at: null, foreground: 1, instruction: instruction?.trim() || null })
  logEvent(app.db, { code: 'REGENERATE', subject: `${r.origin}~${r.app}`, message: `${r.tag}: regenerate asked by ${by}${instruction ? ` (“${instruction.slice(0, 200)}”)` : ''}` })
  app.kick()
  return must(app, id)
}

export function skip(app: App, id: number, reason: string, by: string): ReleaseRow {
  const r = must(app, id)
  if (IN_FLIGHT.has(r.state)) throw new ActionError(`${r.tag} is being written right now`)
  if (r.state === 'published' || r.github_id) throw new ActionError(`${r.tag} is published: unpublish it first`)
  if (!reason.trim()) throw new ActionError('a skip needs a reason')
  setState(app.db, id, 'skipped', `skipped by ${by}: ${reason.trim()}`, { next_try_at: null })
  logEvent(app.db, { code: 'RELEASE_SKIPPED', subject: `${r.origin}~${r.app}`, message: `${r.tag}: ${reason.trim()} (${by})` })
  return must(app, id)
}

/** A person's revision: checked like any other; a failing one is kept, and the release waits for a person. */
export function edit(app: App, id: number, body: string, by: string): { release: ReleaseRow; check: ReturnType<typeof checkBody> } {
  const r = must(app, id)
  if (IN_FLIGHT.has(r.state)) throw new ActionError(`${r.tag} is being written right now`)
  if (r.state === 'already-released' || r.state === 'skipped') throw new ActionError(`${r.tag} is ${r.state}`)
  const facts = latestFacts(app, id)
  if (!facts) throw new ActionError(`${r.tag} has no facts yet: let it be written first`)
  const check = checkBody(body, facts.facts, app.protocol.read().frontmatter, app.config.current.check)
  const n = ((app.db.prepare('SELECT MAX(n) AS n FROM revisions WHERE release_id = ?').get(id) as { n: number | null }).n ?? 0) + 1
  app.db
    .prepare('INSERT INTO revisions (release_id, n, body, by, protocol_sha, facts_sha, check_json, warnings_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, n, body, by, app.protocol.read().sha256, facts.sha256, JSON.stringify(check), '[]', now())
  // A published release's edit is ready again: the publish step updates it on GitHub (§5.6).
  const next = check.ok ? 'ready' : 'needs-attention'
  setState(app.db, id, next, check.ok ? null : `edited note fails its check: ${check.problems.join('; ')}`, { current_rev: n })
  logEvent(app.db, { code: 'RELEASE_EDITED', subject: `${r.origin}~${r.app}`, message: `${r.tag}: revision ${n} by ${by}${check.ok ? '' : ' (fails its check)'}` })
  app.kick()
  return { release: must(app, id), check }
}

export function releaseDetail(app: App, id: number) {
  const r = getRelease(app.db, id)
  if (!r) return null
  const revisions = (app.db.prepare('SELECT * FROM revisions WHERE release_id = ? ORDER BY n DESC').all(id) as { check_json: string | null; warnings_json: string | null }[]).map(({ check_json, warnings_json, ...v }) => ({
    ...v,
    check: check_json ? JSON.parse(check_json) : null,
    warnings: warnings_json ? JSON.parse(warnings_json) : [],
  }))
  const sessions = app.db.prepare('SELECT * FROM sessions WHERE release_id = ? ORDER BY started_at DESC').all(id)
  const usage = app.db.prepare('SELECT session_id, tokens_in, tokens_out, cost_usd, turns, wall_ms FROM usage WHERE release_id = ?').all(id)
  const facts = latestFacts(app, id)
  const live = app.sessions.live().filter((s) => s.releaseId === id).map((s) => ({ id: s.id, kind: s.kind, calls: s.calls, last_tool: s.lastTool ?? null, last_call_at: s.lastCallAt ? new Date(s.lastCallAt).toISOString() : null }))
  const commit = app.db.prepare('SELECT id, sha, message FROM commits WHERE origin = ? AND sha = ?').get(r.origin, r.commit_sha)
  return { ...r, commit, revisions, sessions, usage, facts, live }
}
