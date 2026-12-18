import type { App } from '../context.js'
import { logEvent } from '../events.js'
import { writeRelease } from '../writer/index.js'

/**
 * The writer queue (architecture §4): the releases in `pending`/`retry` that are due, foreground
 * (a person asked) first, then oldest first, at most `writer.concurrency` at once. Runs beside the
 * tick rather than in it, so a ten-minute session never holds up intake.
 */
export class WriterQueue {
  private inflight = new Set<number>()

  constructor(private readonly app: App) {}

  /** Releases a crash left mid-write go back to `retry`, free (invariant 5). */
  recover(): number {
    const r = this.app.db.prepare("UPDATE releases SET state = 'retry', reason = 'resumed after a restart', next_try_at = NULL WHERE state IN ('gathering', 'writing', 'checking')").run()
    if (r.changes) logEvent(this.app.db, { level: 'warn', code: 'WRITES_RESUMED', message: `${r.changes} release(s) were being written at shutdown; queued again` })
    return r.changes
  }

  running(): number[] {
    return [...this.inflight]
  }

  /** The pipeline stage: start what is due, return at once. */
  stage = async (app: App): Promise<void> => {
    const free = app.config.current.writer.concurrency - this.inflight.size
    if (free <= 0) return
    const due = app.db
      .prepare(
        `SELECT id FROM releases WHERE state IN ('pending', 'retry') AND (next_try_at IS NULL OR next_try_at <= ?)
         ORDER BY foreground DESC, id ASC LIMIT ?`,
      )
      .all(new Date().toISOString(), free + this.inflight.size) as { id: number }[]
    for (const { id } of due) {
      if (this.inflight.size >= app.config.current.writer.concurrency) break
      if (this.inflight.has(id)) continue
      this.inflight.add(id)
      const instruction = (app.db.prepare('SELECT instruction FROM releases WHERE id = ?').get(id) as { instruction: string | null }).instruction
      void writeRelease(app, id, { kind: instruction ? 'regenerate' : 'write', instruction })
        .catch((err: Error) => logEvent(app.db, { level: 'error', code: 'WRITE_CRASHED', subject: String(id), message: err.message }))
        .finally(() => {
          this.inflight.delete(id)
          app.kick()
        })
    }
  }
}
