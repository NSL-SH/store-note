import type { Db } from '../db/index.js'
import { now } from '../db/index.js'
import { logEvent } from '../events.js'
import type { Usage } from '../inference/types.js'

/**
 * Token usage, as the backend reported it (Lamplighter's usage/). One row per model call: every
 * writer session and every chat answer. A call the backend reported nothing for is a call, never
 * zero tokens.
 */

export type UsageKind = 'write' | 'repair' | 'regenerate' | 'chat'
export const USAGE_KINDS: readonly UsageKind[] = ['write', 'repair', 'regenerate', 'chat']

export function recordUsage(db: Db, usage: Usage, tag: { kind: UsageKind; releaseId?: number; sessionId?: string }): void {
  try {
    db.prepare(
      `INSERT INTO usage (at, kind, release_id, session_id, tokens_in, tokens_out, cache_read, cache_write, cost_usd, turns, models, wall_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      now(),
      tag.kind,
      tag.releaseId ?? null,
      tag.sessionId ?? null,
      usage.tokens_in ?? null,
      usage.tokens_out ?? null,
      usage.cache_read ?? null,
      usage.cache_write ?? null,
      usage.cost_usd ?? null,
      usage.turns ?? null,
      usage.models?.length ? JSON.stringify(usage.models) : null,
      usage.wall_ms,
    )
  } catch (err) {
    logEvent(db, { level: 'warn', code: 'USAGE_NOT_RECORDED', message: `usage of a ${tag.kind} call not recorded: ${(err as Error).message}` })
  }
}

export interface UsageDay {
  day: string
  calls: number
  unreported: number
  in: number
  out: number
  cache_read: number
  cost_usd: number
  by_kind: Partial<Record<UsageKind, { in: number; out: number }>>
}

export interface UsageSubject {
  name: string
  calls: number
  in: number
  out: number
  cost_usd: number
}

export interface UsageSummary {
  days: UsageDay[]
  apps: UsageSubject[]
  totals: { calls: number; unreported: number; in: number; out: number; cache_read: number; cache_write: number; cost_usd: number; releases: number; per_release_usd: number | null }
  /** When usage was first recorded: a day before it was not measured. */
  since: string | null
}

export function summarizeUsage(db: Db, days = 30): UsageSummary {
  const since = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10)
  const rows = db.prepare('SELECT * FROM usage WHERE at >= ? ORDER BY at').all(since) as {
    at: string
    kind: UsageKind
    tokens_in: number | null
    tokens_out: number | null
    cache_read: number | null
    cache_write: number | null
    cost_usd: number | null
  }[]
  const byDay = new Map<string, UsageDay>()
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10)
    byDay.set(d, { day: d, calls: 0, unreported: 0, in: 0, out: 0, cache_read: 0, cost_usd: 0, by_kind: {} })
  }
  const totals = { calls: 0, unreported: 0, in: 0, out: 0, cache_read: 0, cache_write: 0, cost_usd: 0 }
  for (const r of rows) {
    const d = byDay.get(r.at.slice(0, 10))
    if (!d) continue
    d.calls++
    totals.calls++
    if (r.tokens_in === null) {
      d.unreported++
      totals.unreported++
      continue
    }
    d.in += r.tokens_in
    d.out += r.tokens_out ?? 0
    d.cache_read += r.cache_read ?? 0
    d.cost_usd += r.cost_usd ?? 0
    totals.in += r.tokens_in
    totals.out += r.tokens_out ?? 0
    totals.cache_read += r.cache_read ?? 0
    totals.cache_write += r.cache_write ?? 0
    totals.cost_usd += r.cost_usd ?? 0
    const k = (d.by_kind[r.kind] ??= { in: 0, out: 0 })
    k.in += r.tokens_in
    k.out += r.tokens_out ?? 0
  }
  const releases = (db.prepare("SELECT COUNT(DISTINCT release_id) AS n FROM usage WHERE at >= ? AND release_id IS NOT NULL").get(since) as { n: number }).n
  const apps = db
    .prepare(
      `SELECT r.app AS name, COUNT(*) AS calls, COALESCE(SUM(u.tokens_in), 0) AS "in", COALESCE(SUM(u.tokens_out), 0) AS out, COALESCE(SUM(u.cost_usd), 0) AS cost_usd
       FROM usage u JOIN releases r ON r.id = u.release_id WHERE u.at >= ? GROUP BY r.app ORDER BY cost_usd DESC, "in" DESC LIMIT 10`,
    )
    .all(since) as UsageSubject[]
  const first = (db.prepare('SELECT MIN(at) AS at FROM usage').get() as { at: string | null }).at
  return { days: [...byDay.values()], apps, totals: { ...totals, releases, per_release_usd: releases && totals.cost_usd ? totals.cost_usd / releases : null }, since: first }
}
