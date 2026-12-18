import type { FastifyInstance } from 'fastify'
import type { App } from '../context.js'
import { execTool, ToolInputError } from '../tools/workspace.js'

/**
 * The writer's tools over plain HTTP: what the prompt tells a curl-wielding agent to use. Past the
 * gate guard (OWN_AUTH): the per-session token is the authentication, and it opens one release.
 */
export function registerWs(f: FastifyInstance, app: App): void {
  f.post('/api/v1/ws/:tool', async (req, reply) => {
    const s = app.sessions.lookup(req.headers['x-session-token'] as string | undefined)
    if (!s) return reply.code(401).type('text/plain').send('unknown or expired session token')
    try {
      const out = await execTool(app, s, (req.params as { tool: string }).tool, req.body ?? {})
      return reply.type('text/plain; charset=utf-8').send(out)
    } catch (err) {
      const code = err instanceof ToolInputError ? 400 : 502
      return reply.code(code).type('text/plain; charset=utf-8').send(`error: ${(err as Error).message}`)
    }
  })
}
