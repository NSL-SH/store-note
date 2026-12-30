import { closeAlert, openAlert } from '../alerts/index.js'
import type { App } from '../context.js'
import { now } from '../db/index.js'
import { detectCommit, isInfra } from '../detect/index.js'
import { logEvent } from '../events.js'
import { pendingCommits } from '../intake/record.js'
import { pollOrigin } from '../intake/poll.js'
import { getOrigin, listOrigins } from '../origins/index.js'

/** A step the pipeline runs after intake and detection on every tick (the writer queue, M3). */
export type Stage = (app: App) => Promise<void>

/** No tick has ended well for this long: nothing is detected, written or published. */
const STALLED_MS = 30 * 60_000

/**
 * The timer (architecture §4): polls origins that are due, detects new commits in order, then runs
 * the later stages. One tick at a time; `nudge` asks for one now. Nothing here invents work: every
 * tick re-reads what is due from the database (Touchstone invariant 8).
 */
export class Pipeline {
  private timer: NodeJS.Timeout | null = null
  private running = false
  private again = false
  private lastGood = Date.now()
  private lastError = ''
  readonly stages: Stage[] = []

  constructor(private readonly app: App) {}

  start(): void {
    const loop = () => {
      this.watch()
      void this.tick()
      this.timer = setTimeout(loop, this.app.config.current.writer.tick_s * 1000)
      this.timer.unref?.()
    }
    loop()
  }

  /** Outside the tick, which cannot report that it fails or hangs itself. */
  watch(at = Date.now()): void {
    if (at - this.lastGood > STALLED_MS) openAlert(this.app.db, 'pipeline.stalled', 'The pipeline has stopped', this.running ? 'A tick has not ended. Restart the app.' : this.lastError)
    else closeAlert(this.app.db, 'pipeline.stalled', 'a tick ended well')
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  nudge(): void {
    if (this.running) this.again = true
    else void this.tick()
  }

  async pollNow(originId: string): Promise<{ added: number; note: string }> {
    const o = getOrigin(this.app.db, originId)
    if (!o) throw new Error(`no store "${originId}"`)
    const r = await pollOrigin(this.app, o)
    this.nudge()
    return r
  }

  async tick(): Promise<void> {
    if (this.running) {
      this.again = true
      return
    }
    this.running = true
    try {
      do {
        this.again = false
        await this.pollDue()
        await this.detectPending()
        for (const stage of this.stages) await stage(this.app)
        this.lastGood = Date.now()
      } while (this.again)
    } catch (err) {
      this.lastError = (err as Error).message
      logEvent(this.app.db, { level: 'error', code: 'TICK_FAILED', message: (err as Error).message })
    } finally {
      this.running = false
    }
  }

  private async pollDue(): Promise<void> {
    const everyMs = this.app.config.current.intake.poll_min * 60_000
    for (const o of listOrigins(this.app.db, this.app.config.current.origins)) {
      const last = o.last_poll_at ? Date.parse(o.last_poll_at) : 0
      if (!o.watermark_sha || Date.now() - last >= everyMs) await pollOrigin(this.app, o)
    }
  }

  async detectPending(): Promise<number> {
    let n = 0
    for (;;) {
      const batch = pendingCommits(this.app.db, 20)
      if (!batch.length) return n
      for (const row of batch) {
        try {
          await detectCommit(this.app, row)
          n++
        } catch (err) {
          const msg = (err as Error).message
          if (isInfra(err)) {
            // Stays `new`: the next tick tries again; nothing after it in this origin runs first.
            this.app.db.prepare('UPDATE commits SET reason = ? WHERE id = ?').run(`waiting: ${msg}`, row.id)
            logEvent(this.app.db, { level: 'warn', code: 'DETECT_DEFERRED', subject: row.origin, message: `${row.sha.slice(0, 7)}: ${msg}` })
            return n
          }
          this.app.db.prepare("UPDATE commits SET state = 'error', reason = ?, done_at = ? WHERE id = ?").run(msg, now(), row.id)
          logEvent(this.app.db, { level: 'error', code: 'DETECT_FAILED', subject: row.origin, message: `${row.sha.slice(0, 7)}: ${msg}` })
        }
      }
    }
  }
}
