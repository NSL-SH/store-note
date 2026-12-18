import type { FastifyInstance } from 'fastify'
import type { Db } from '../db/index.js'
import { openAlerts } from '../alerts/index.js'

/** Counts only: the probe is open past the gate, so it carries no titles, apps or links (§8.4). */
export function health(db: Db): { ok: boolean; alerts: number; needs_attention: number } {
  const alerts = openAlerts(db)
  const needs_attention = (db.prepare("SELECT COUNT(*) AS n FROM releases WHERE state = 'needs-attention'").get() as { n: number }).n
  return { ok: alerts.length === 0 && needs_attention === 0, alerts: alerts.length, needs_attention }
}

/** `GET /status/health` for Uptime Kuma: 200 while nothing is wrong, 503 otherwise. */
export function registerStatus(f: FastifyInstance, db: Db): void {
  f.get('/status/health', async (_req, reply) => {
    const h = health(db)
    reply.header('cache-control', 'no-store')
    return reply.code(h.ok ? 200 : 503).send(h)
  })
}
