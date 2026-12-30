import { closeAlert, openAlert, openAlerts, recentAlerts } from '../alerts/index.js'
import type { App } from '../context.js'
import { now } from '../db/index.js'
import { listEvents } from '../events.js'
import { rateState, tokenExpiry } from '../github/http.js'
import { listOrigins } from '../origins/index.js'

/**
 * The Status page and the agent probe (architecture §8.4). The probe runs on a timer and on
 * *Probe now*; its last answer is kept in memory, so the page never waits on the agent.
 */

export interface ProbeState {
  ok: boolean
  detail: string
  at: string
}

let lastProbe: ProbeState | null = null
const PROBE_EVERY_MS = 10 * 60_000

export async function probeAgent(app: App): Promise<ProbeState> {
  let r: { ok: boolean; detail: string }
  try {
    r = await app.driver().probe()
  } catch (err) {
    r = { ok: false, detail: (err as Error).message }
  }
  lastProbe = { ...r, at: now() }
  if (r.ok) {
    closeAlert(app.db, 'agent.unreachable', 'the probe answered')
    closeAlert(app.db, 'agent.auth', 'the probe answered')
  } else if (/401|403|auth|unauthori[sz]ed|forbidden|log ?in/i.test(r.detail)) openAlert(app.db, 'agent.auth', 'The writer agent refused Store Note', r.detail)
  else openAlert(app.db, 'agent.unreachable', 'The writer agent cannot be reached', r.detail)
  return lastProbe
}

/** Pipeline stage: probe now and then, and watch the GitHub rate budget. */
export async function statusStage(app: App): Promise<void> {
  if (!lastProbe || Date.now() - Date.parse(lastProbe.at) > PROBE_EVERY_MS) await probeAgent(app)
  const r = rateState()
  if (r.limit && r.remaining !== undefined && r.remaining < r.limit * 0.05) {
    openAlert(app.db, 'github.rate', 'GitHub API budget nearly spent', `${r.remaining} of ${r.limit} requests left until ${r.reset_at ?? '?'}${r.authenticated ? '' : ': no token, so the anonymous budget of 60 an hour applies'}.`)
  } else if (r.remaining !== undefined) closeAlert(app.db, 'github.rate', 'budget recovered')
}

export function statusReport(app: App) {
  const states = Object.fromEntries((app.db.prepare('SELECT state, COUNT(*) AS n FROM releases GROUP BY state').all() as { state: string; n: number }[]).map((r) => [r.state, r.n]))
  const attention = app.db.prepare("SELECT id, app, version, tag, reason, updated_at FROM releases WHERE state = 'needs-attention' ORDER BY updated_at DESC LIMIT 50").all()
  const commitsWaiting = (app.db.prepare("SELECT COUNT(*) AS n FROM commits WHERE state = 'new'").get() as { n: number }).n
  const c = app.config.current
  return {
    agent: { driver: c.inference.driver, url: c.inference.driver === 'fake' ? null : c.inference.url, probe: lastProbe, live_sessions: app.sessions.live().length },
    github: { token: !!app.secrets.githubToken(), token_expires_at: tokenExpiry() ?? null, rate: rateState() },
    publish: { armed: c.publish.armed },
    stores: listOrigins(app.db, c.origins).map((o) => ({
      id: o.id,
      repo: o.repo,
      ref: o.ref,
      watermark: o.watermark_sha,
      last_poll_at: o.last_poll_at,
      last_hook_at: o.last_hook_at,
      last_error: o.last_error,
      poll_min: c.intake.poll_min,
    })),
    queue: { states, commits_waiting: commitsWaiting },
    attention,
    alerts: openAlerts(app.db),
    recent_alerts: recentAlerts(app.db, 30),
    events: listEvents(app.db, { limit: 100 }),
  }
}
