import { closeAlert, openAlert } from '../alerts/index.js'
import { checkBody, type CheckResult } from '../check/index.js'
import type { App } from '../context.js'
import { now } from '../db/index.js'
import { logEvent } from '../events.js'
import { GatherDeferred, gather, type Facts } from '../gather/index.js'
import { factsMarkdown } from '../gather/render.js'
import { InferenceError } from '../inference/types.js'
import { getOrigin } from '../origins/index.js'
import { getRelease, setState, type ReleaseRow } from '../releases/index.js'
import type { Session, SessionKind } from '../sessions/session.js'
import { execTool, toolSpecs } from '../tools/workspace.js'
import { recordUsage } from '../usage/index.js'

/** Minutes before the next try, by consecutive failures (architecture §5.8). */
export const BACKOFF_MIN = [1, 5, 15, 60]
export const backoffMs = (n: number) => (BACKOFF_MIN[Math.min(n, BACKOFF_MIN.length - 1)] ?? 60) * 60_000

export interface WriteOptions {
  kind: 'write' | 'regenerate'
  instruction?: string | null
}

type Outcome =
  | { status: 'finished'; body: string; warnings: string[]; session: Session }
  | { status: 'cannot'; reason: string; session: Session }
  | { status: 'no-finish'; text: string; session: Session }

function prompt(app: App, facts: Facts, kind: SessionKind, extra: { instruction?: string | null; body?: string; problems?: string[] }): string {
  const protocol = app.protocol.read()
  const parts = [protocol.body.trim(), '']
  if (kind === 'repair') {
    parts.push(
      '## This is a repair turn',
      '',
      "Your note was checked by Store Note and refused for the reasons below. Fix exactly these and call `finish` again with the whole corrected note. Keep everything else as it was.",
      '',
      ...extra.problems!.map((p) => `- ${p}`),
      '',
      '### The refused note',
      '',
      '````markdown',
      extra.body!,
      '````',
      '',
    )
  }
  if (extra.instruction) parts.push('## Instruction from the person who asked for this note', '', extra.instruction.trim(), '')
  parts.push(factsMarkdown(facts))
  return parts.join('\n')
}

async function runSession(app: App, rel: ReleaseRow, facts: Facts, kind: SessionKind, extra: Parameters<typeof prompt>[3]): Promise<Outcome> {
  const origin = getOrigin(app.db, rel.origin)!
  const cfg = app.config.current
  const driver = app.driver()
  const s = app.sessions.open({
    kind,
    releaseId: rel.id,
    origin,
    app: rel.app,
    commitSha: rel.commit_sha,
    parentSha:
      (app.db.prepare('SELECT parent FROM commits WHERE origin = ? AND sha = ?').get(rel.origin, rel.commit_sha) as { parent: string | null } | undefined)?.parent ??
      (await app.github.commit(origin.repo, rel.commit_sha)).parents[0]?.sha ??
      null,
    facts,
    timeoutS: cfg.writer.timeout_s,
  })
  app.db.prepare('INSERT INTO sessions (id, release_id, kind, started_at) VALUES (?, ?, ?, ?)').run(s.id, rel.id, kind, now())
  const end = (outcome: string, failure: string | null, detail: string | null) =>
    app.db.prepare('UPDATE sessions SET ended_at = ?, outcome = ?, failure = ?, detail = ?, calls = ? WHERE id = ?').run(now(), outcome, failure, detail?.slice(0, 4000) ?? null, s.calls, s.id)
  try {
    const result = await driver.runSession({
      sessionId: s.agentSessionId,
      prompt: prompt(app, facts, kind, extra),
      timeoutS: cfg.writer.timeout_s,
      tools: toolSpecs(),
      exec: (name, args) => execTool(app, s, name, args),
      callback: { url: `${cfg.callback_url.replace(/\/$/, '')}/api/v1/ws`, token: s.token },
      isDone: () => !!s.done,
    })
    recordUsage(app.db, result.usage, { kind, releaseId: rel.id, sessionId: s.id })
    const d = s.done as Session['done']
    if (d?.status === 'finished') {
      end('finished', null, d.warnings.length ? `warnings: ${d.warnings.join(' · ')}` : null)
      return { status: 'finished', body: d.body, warnings: d.warnings, session: s }
    }
    if (d?.status === 'cannot') {
      end('cannot', null, d.reason)
      return { status: 'cannot', reason: d.reason, session: s }
    }
    end('no-finish', null, result.text.slice(-2000))
    return { status: 'no-finish', text: result.text, session: s }
  } catch (err) {
    if (err instanceof InferenceError) end('infra', err.kind, err.message)
    else end('error', 'error', (err as Error).message)
    throw err
  } finally {
    app.sessions.close(s)
  }
}

function saveRevision(app: App, rel: ReleaseRow, o: { body: string; warnings: string[]; session: Session }, facts: { sha256: string }, check: CheckResult, instruction: string | null): number {
  const n = ((app.db.prepare('SELECT MAX(n) AS n FROM revisions WHERE release_id = ?').get(rel.id) as { n: number | null }).n ?? 0) + 1
  app.db
    .prepare('INSERT INTO revisions (release_id, n, body, by, instruction, protocol_sha, facts_sha, session_id, check_json, warnings_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(rel.id, n, o.body, o.session.kind === 'repair' ? 'writer (repair)' : 'writer', instruction, app.protocol.read().sha256, facts.sha256, o.session.id, JSON.stringify(check), JSON.stringify(o.warnings), now())
  return n
}

/** Consecutive infrastructure failures of this release's sessions and gathers, newest first. */
function infraStreak(app: App, releaseId: number): number {
  const rows = app.db.prepare("SELECT outcome FROM sessions WHERE release_id = ? ORDER BY started_at DESC LIMIT 10").all(releaseId) as { outcome: string | null }[]
  let n = 0
  for (const r of rows) {
    if (r.outcome !== 'infra') break
    n++
  }
  return n
}

/**
 * Write one release: gather, a session, the check, one repair turn. Infrastructure failures
 * (GitHub, a registry, the agent) put it back in `retry` without spending an attempt
 * (invariant 5); a session that ends without a note spends one; `cannot` and a second failed
 * check go to a person (`needs-attention`).
 */
export async function writeRelease(app: App, releaseId: number, opts: WriteOptions = { kind: 'write' }): Promise<ReleaseRow> {
  let rel = getRelease(app.db, releaseId)!
  const cfg = app.config.current
  const instruction = opts.instruction ?? rel.instruction ?? null
  const retryInfra = (why: string, streak: number) => {
    setState(app.db, rel.id, 'retry', `waiting: ${why}`, { next_try_at: new Date(Date.now() + backoffMs(streak)).toISOString() })
    logEvent(app.db, { level: 'warn', code: 'WRITE_DEFERRED', subject: `${rel.origin}~${rel.app}`, message: `${rel.tag}: ${why} (no attempt spent)` })
  }
  const spend = (why: string) => {
    const attempts = rel.attempts + 1
    if (attempts >= cfg.writer.max_attempts) {
      setState(app.db, rel.id, 'needs-attention', `${why} (after ${attempts} attempts)`, { attempts, next_try_at: null })
      logEvent(app.db, { level: 'warn', code: 'RELEASE_NEEDS_ATTENTION', subject: `${rel.origin}~${rel.app}`, message: `${rel.tag}: ${why}` })
    } else {
      setState(app.db, rel.id, 'retry', why, { attempts, next_try_at: new Date(Date.now() + backoffMs(attempts - 1)).toISOString() })
    }
  }

  setState(app.db, rel.id, 'gathering', null)
  let facts: { facts: Facts; sha256: string }
  try {
    facts = await gather(app, rel)
  } catch (err) {
    if (err instanceof GatherDeferred) {
      app.db.prepare("INSERT INTO sessions (id, release_id, kind, started_at, ended_at, outcome, failure, detail) VALUES (lower(hex(randomblob(16))), ?, 'gather', ?, ?, 'infra', 'gather', ?)").run(rel.id, now(), now(), err.message)
      retryInfra(`gathering: ${err.message}`, infraStreak(app, rel.id))
    } else spend(`gathering failed: ${(err as Error).message}`)
    return getRelease(app.db, rel.id)!
  }

  setState(app.db, rel.id, 'writing', null)
  let out: Outcome
  try {
    out = await runSession(app, rel, facts.facts, opts.kind, { instruction })
  } catch (err) {
    if (err instanceof InferenceError) {
      if (err.kind === 'auth') openAlert(app.db, 'agent.auth', 'The writer agent refused Store Note', `${err.message}. Check the bearer in Settings, or sign claude-code in again.`)
      else if (err.kind === 'missing') openAlert(app.db, 'agent.unreachable', 'The writer agent cannot be reached', err.message)
      retryInfra(`agent ${err.kind}: ${err.message}`, infraStreak(app, rel.id))
    } else spend(`session failed: ${(err as Error).message}`)
    return getRelease(app.db, rel.id)!
  }
  closeAlert(app.db, 'agent.unreachable', 'a session ran')
  closeAlert(app.db, 'agent.auth', 'a session ran')
  rel = getRelease(app.db, rel.id)!

  if (out.status === 'cannot') {
    setState(app.db, rel.id, 'needs-attention', `the writer could not write a truthful note: ${out.reason}`, { attempts: rel.attempts + 1, next_try_at: null })
    logEvent(app.db, { level: 'warn', code: 'WRITER_CANNOT', subject: `${rel.origin}~${rel.app}`, message: `${rel.tag}: ${out.reason}` })
    return getRelease(app.db, rel.id)!
  }
  if (out.status === 'no-finish') {
    spend('the writer stopped without calling finish')
    return getRelease(app.db, rel.id)!
  }

  setState(app.db, rel.id, 'checking', null)
  const fm = app.protocol.read().frontmatter
  let check = checkBody(out.body, facts.facts, fm, cfg.check)
  let rev = saveRevision(app, rel, out, facts, check, instruction)
  if (!check.ok) {
    logEvent(app.db, { level: 'info', code: 'CHECK_FAILED', subject: `${rel.origin}~${rel.app}`, message: `${rel.tag} r${rev}: ${check.problems.join('; ')}; one repair turn` })
    let repaired: Outcome
    try {
      repaired = await runSession(app, rel, facts.facts, 'repair', { instruction, body: out.body, problems: check.problems })
    } catch (err) {
      if (err instanceof InferenceError) retryInfra(`agent ${err.kind} during the repair: ${err.message}`, infraStreak(app, rel.id))
      else spend(`repair session failed: ${(err as Error).message}`)
      app.db.prepare('UPDATE releases SET current_rev = ? WHERE id = ?').run(rev, rel.id)
      return getRelease(app.db, rel.id)!
    }
    if (repaired.status === 'finished') {
      check = checkBody(repaired.body, facts.facts, fm, cfg.check)
      rev = saveRevision(app, rel, repaired, facts, check, instruction)
    }
    if (repaired.status !== 'finished' || !check.ok) {
      const why = repaired.status === 'finished' ? check.problems.join('; ') : repaired.status === 'cannot' ? `repair: ${repaired.reason}` : 'the repair turn ended without a note'
      setState(app.db, rel.id, 'needs-attention', `the note failed its check twice: ${why}`, { current_rev: rev, attempts: rel.attempts + 1, next_try_at: null })
      logEvent(app.db, { level: 'warn', code: 'RELEASE_NEEDS_ATTENTION', subject: `${rel.origin}~${rel.app}`, message: `${rel.tag}: ${why}` })
      return getRelease(app.db, rel.id)!
    }
  }
  setState(app.db, rel.id, 'ready', null, { current_rev: rev, next_try_at: null, instruction })
  logEvent(app.db, { code: 'NOTE_READY', subject: `${rel.origin}~${rel.app}`, message: `${rel.tag}: revision ${rev} passed its check` })
  return getRelease(app.db, rel.id)!
}
