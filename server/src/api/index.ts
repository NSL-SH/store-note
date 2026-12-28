import type { FastifyInstance } from 'fastify'
import type { App } from '../context.js'
import { VERSION } from '../version.js'
import { health } from './status.js'
import { registerCommitRoutes } from './commits.js'
import { registerAppRoutes } from './apps.js'
import { registerReleaseRoutes } from './releases.js'
import { registerSettingsRoutes } from './settings.js'
import { registerWeeklyRoutes } from './weekly.js'
import { registerOpsRoutes } from './ops.js'

/** REST for the SPA, under /api/v1 (gate-guarded in deployment). Routes join as milestones land. */
export function registerApi(f: FastifyInstance, app: App): void {
  f.get('/healthz', async () => ({ ok: true, version: VERSION }))

  registerCommitRoutes(f, app)
  registerAppRoutes(f, app)
  registerSettingsRoutes(f, app)
  registerOpsRoutes(f, app)
  registerWeeklyRoutes(f, app)
  registerReleaseRoutes(f, app)

  f.get('/api/v1/overview', async () => {
    const h = health(app.db)
    const count = (sql: string) => (app.db.prepare(sql).get() as { n: number }).n
    return {
      version: VERSION,
      armed: app.config.current.publish.armed,
      alerts: h.alerts,
      needs_attention: h.needs_attention,
      ready: count("SELECT COUNT(*) AS n FROM releases WHERE state = 'ready'"),
      queued: count("SELECT COUNT(*) AS n FROM releases WHERE state IN ('pending', 'retry', 'gathering', 'writing', 'checking')"),
    }
  })
}
