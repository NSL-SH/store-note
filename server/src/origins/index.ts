import type { Origin } from '../config/index.js'
import type { Db } from '../db/index.js'

/** An origin as the database keeps it: the config's shape plus intake state (architecture §7). */
export interface OriginRow extends Origin {
  watermark_sha: string | null
  last_poll_at: string | null
  last_hook_at: string | null
  last_error: string | null
}

/** Mirror config.origins into the table; rows of origins taken out of config stay (their commits do). */
export function syncOrigins(db: Db, origins: Origin[]): void {
  const up = db.prepare(
    `INSERT INTO origins (id, repo, ref, apps_path) VALUES (@id, @repo, @ref, @apps_path)
     ON CONFLICT(id) DO UPDATE SET repo = excluded.repo, ref = excluded.ref, apps_path = excluded.apps_path`,
  )
  db.transaction(() => {
    for (const o of origins) {
      const prev = getOrigin(db, o.id)
      // Another repository or branch is another history: start it fresh (D8).
      if (prev && (prev.repo.toLowerCase() !== o.repo.toLowerCase() || prev.ref !== o.ref)) db.prepare('UPDATE origins SET watermark_sha = NULL WHERE id = ?').run(o.id)
      up.run(o)
    }
  })()
}

export function getOrigin(db: Db, id: string): OriginRow | undefined {
  return db.prepare('SELECT * FROM origins WHERE id = ?').get(id) as OriginRow | undefined
}

/** The configured origins, with their state. */
export function listOrigins(db: Db, configured: Origin[]): OriginRow[] {
  return configured.map((o) => getOrigin(db, o.id)).filter((o): o is OriginRow => !!o)
}

export function originByRepo(db: Db, configured: Origin[], repo: string): OriginRow[] {
  return listOrigins(db, configured).filter((o) => o.repo.toLowerCase() === repo.toLowerCase())
}
