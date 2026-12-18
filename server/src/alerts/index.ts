import type { Db } from '../db/index.js'
import { now } from '../db/index.js'
import { logEvent } from '../events.js'

/**
 * Deduplicated conditions that need a person (architecture §8.4). The code that sees a condition
 * opens its key; the code that sees it gone closes it. One open row per key; reopening an open key
 * refreshes its title and detail.
 */
export interface AlertRow {
  id: number
  key: string
  title: string
  detail: string | null
  opened_at: string
  updated_at: string
  closed_at: string | null
  resolution: string | null
}

export function openAlert(db: Db, key: string, title: string, detail?: string): void {
  const open = db.prepare('SELECT id FROM alerts WHERE key = ? AND closed_at IS NULL').get(key) as { id: number } | undefined
  if (open) {
    db.prepare('UPDATE alerts SET title = ?, detail = ?, updated_at = ? WHERE id = ?').run(title, detail ?? null, now(), open.id)
    return
  }
  db.prepare('INSERT INTO alerts (key, title, detail, opened_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(key, title, detail ?? null, now(), now())
  logEvent(db, { level: 'warn', code: 'ALERT_OPENED', subject: key, message: title, detail })
}

export function closeAlert(db: Db, key: string, resolution = 'condition gone'): boolean {
  const r = db.prepare('UPDATE alerts SET closed_at = ?, resolution = ? WHERE key = ? AND closed_at IS NULL').run(now(), resolution, key)
  if (r.changes) logEvent(db, { code: 'ALERT_CLOSED', subject: key, message: resolution })
  return r.changes > 0
}

export function isOpen(db: Db, key: string): boolean {
  return !!db.prepare('SELECT 1 FROM alerts WHERE key = ? AND closed_at IS NULL').get(key)
}

export function openAlerts(db: Db): AlertRow[] {
  return db.prepare('SELECT * FROM alerts WHERE closed_at IS NULL ORDER BY opened_at DESC').all() as AlertRow[]
}

export function recentAlerts(db: Db, limit = 50): AlertRow[] {
  return db.prepare('SELECT * FROM alerts ORDER BY id DESC LIMIT ?').all(limit) as AlertRow[]
}
