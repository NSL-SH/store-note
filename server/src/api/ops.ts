import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'node:crypto'
import { z } from 'zod/v3'
import { confirm, messages, newThread, runTurn } from '../chat/index.js'
import type { App } from '../context.js'
import { logEvent } from '../events.js'
import { SETTING, getSetting, setSetting } from '../settings.js'
import { probeAgent, statusReport } from '../status/index.js'

/** Chat, Status and the admin MCP token (architecture §8.2–8.4). */
export function registerOpsRoutes(f: FastifyInstance, app: App): void {
  f.get('/api/v1/status', async () => statusReport(app))
  f.post('/api/v1/status/probe', async () => probeAgent(app))

  f.get('/api/v1/chat', async () => ({ messages: messages(app) }))
  f.post('/api/v1/chat', async (req, reply) => {
    const b = z.object({ text: z.string().trim().min(1).max(8000) }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'text is required' })
    return { messages: await runTurn(app, b.data.text) }
  })
  f.post('/api/v1/chat/confirm', async (req, reply) => {
    const b = z.object({ id: z.number().int(), word: z.string() }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'id and word are required' })
    try {
      return { messages: await confirm(app, b.data.id, b.data.word) }
    } catch (err) {
      return reply.code(409).send({ error: (err as Error).message })
    }
  })
  f.delete('/api/v1/chat', async () => ({ thread: newThread(app) }))

  f.get('/api/v1/settings/mcp-token', async () => ({ token: getSetting(app.db, SETTING.adminMcpToken) ?? null }))
  f.post('/api/v1/settings/mcp-token/rotate', async () => {
    const token = randomBytes(24).toString('base64url')
    setSetting(app.db, SETTING.adminMcpToken, token)
    logEvent(app.db, { level: 'warn', code: 'MCP_TOKEN_ROTATED', message: 'admin MCP token rotated: update it in beaconify' })
    return { token }
  })
}
