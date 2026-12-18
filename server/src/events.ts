import type { Db } from './db/index.js'
import { now } from './db/index.js'

export type Level = 'info' | 'warn' | 'error'

export interface EventRow {
  id: number
  at: string
  level: Level
  code: string
  subject: string | null
  message: string
  detail: string | null
}

/** The operations log. Every state change worth explaining later writes one row. */
export function logEvent(
  db: Db,
  e: { level?: Level; code: string; subject?: string | null; message: string; detail?: unknown },
): void {
  db.prepare('INSERT INTO events (at, level, code, subject, message, detail) VALUES (?, ?, ?, ?, ?, ?)').run(
    now(),
    e.level ?? 'info',
    e.code,
    e.subject ?? null,
    e.message,
    e.detail === undefined ? null : typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail),
  )
}

export function listEvents(db: Db, opts: { limit?: number; subject?: string } = {}): EventRow[] {
  const limit = Math.min(opts.limit ?? 100, 500)
  if (opts.subject) return db.prepare('SELECT * FROM events WHERE subject = ? ORDER BY id DESC LIMIT ?').all(opts.subject, limit) as EventRow[]
  return db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT ?').all(limit) as EventRow[]
}

/** Retention: timer-driven writers (polls) would otherwise grow the log forever. */
export function trimEvents(db: Db, keepDays: number): number {
  const before = new Date(Date.now() - keepDays * 86_400_000).toISOString()
  return db.prepare('DELETE FROM events WHERE at < ?').run(before).changes
}
