import type { Db } from '../db/index.js'
import { now } from '../db/index.js'

export type Via = 'hook' | 'poll' | 'manual' | 'replay'

export interface CommitInfo {
  sha: string
  parent: string | null
  message: string
  author: string
  committed_at: string | null
  /** Changed paths when the source carried them (webhook, commits/{sha}); null = detect fetches them. */
  files: string[] | null
}

export interface CommitRow {
  id: number
  origin: string
  sha: string
  parent: string | null
  message: string
  author: string
  committed_at: string | null
  files: string | null
  via: Via
  state: 'new' | 'done' | 'error'
  reason: string | null
  seen_at: string
  done_at: string | null
}

/**
 * Record commits in order, then move the watermark, in one transaction (invariant 10): a crash
 * leaves either both or neither, so a commit is never skipped. A commit already recorded is left
 * as it is (a webhook and a poll seeing the same push make one row).
 */
export function recordCommits(db: Db, origin: string, commits: CommitInfo[], via: Via, watermark?: string): number {
  const ins = db.prepare(
    `INSERT OR IGNORE INTO commits (origin, sha, parent, message, author, committed_at, files, via, seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  let added = 0
  db.transaction(() => {
    for (const c of commits) {
      added += ins.run(origin, c.sha, c.parent, c.message, c.author, c.committed_at, c.files ? JSON.stringify(c.files) : null, via, now()).changes
    }
    if (watermark) db.prepare('UPDATE origins SET watermark_sha = ? WHERE id = ?').run(watermark, origin)
  })()
  return added
}

export function getCommit(db: Db, id: number): CommitRow | undefined {
  return db.prepare('SELECT * FROM commits WHERE id = ?').get(id) as CommitRow | undefined
}

export function findCommit(db: Db, origin: string, sha: string): CommitRow | undefined {
  return db.prepare('SELECT * FROM commits WHERE origin = ? AND (sha = ? OR sha LIKE ?)').get(origin, sha, `${sha}%`) as CommitRow | undefined
}

export function pendingCommits(db: Db, limit = 20): CommitRow[] {
  return db.prepare("SELECT * FROM commits WHERE state = 'new' ORDER BY id LIMIT ?").all(limit) as CommitRow[]
}
