import type { Db } from '../db/index.js'
import { now } from '../db/index.js'

export type ReleaseState = 'pending' | 'gathering' | 'writing' | 'checking' | 'retry' | 'ready' | 'published' | 'needs-attention' | 'skipped' | 'already-released'

export interface ReleaseRow {
  id: number
  origin: string
  app: string
  version: string
  old_version: string | null
  tag: string
  commit_sha: string
  kind: 'new' | 'bump'
  state: ReleaseState
  reason: string | null
  attempts: number
  next_try_at: string | null
  foreground: number
  github_id: number | null
  url: string | null
  published_at: string | null
  current_rev: number | null
  instruction: string | null
  hold: number
  created_at: string
  updated_at: string
}

export function getRelease(db: Db, id: number): ReleaseRow | undefined {
  return db.prepare('SELECT * FROM releases WHERE id = ?').get(id) as ReleaseRow | undefined
}

export function setState(db: Db, id: number, state: ReleaseState, reason: string | null = null, extra: Partial<Pick<ReleaseRow, 'attempts' | 'next_try_at' | 'github_id' | 'url' | 'published_at' | 'current_rev' | 'instruction' | 'foreground' | 'hold'>> = {}): void {
  const cols = Object.keys(extra)
  db.prepare(`UPDATE releases SET state = ?, reason = ?, updated_at = ?${cols.map((c) => `, ${c} = ?`).join('')} WHERE id = ?`).run(state, reason, now(), ...cols.map((c) => (extra as Record<string, unknown>)[c]), id)
}
