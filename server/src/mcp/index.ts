import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { timingSafeEqual } from 'node:crypto'
import type { App } from '../context.js'
import { SETTING, getSetting } from '../settings.js'
import { ADMIN_TOOLS, asText } from '../tools/admin.js'
import { VERSION } from '../version.js'

/**
 * `/mcp/admin` (architecture §8.3): the admin tools over stateless Streamable HTTP, behind a
 * bearer, reached through beaconify. Off when `admin_mcp.enabled` is false; read tools only when
 * `admin_mcp.read_only` is set. Chat-only tools never appear here.
 */

const INSTRUCTIONS = `Store Note writes the release notes of a CasaOS app store: it watches the store's commits,
decides per app whether a commit makes a release, has a writer agent write the note, checks it, and
publishes it as a GitHub Release when publishing is armed.

This surface reads releases, commits, apps, the protocol, status and usage; runs a commit through
detection; regenerates or skips a release; and edits the writer protocol. It cannot arm publishing,
publish, unpublish or touch the GitHub token: those belong to a person in Store Note's UI.`

function secretEquals(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

async function serve(req: FastifyRequest, reply: FastifyReply, build: () => McpServer) {
  const server = build()
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  reply.raw.on('close', () => {
    void transport.close()
    void server.close()
  })
  await server.connect(transport)
  reply.hijack()
  await transport.handleRequest(req.raw, reply.raw, req.body)
}

function text(t: string, isError = false) {
  return { content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) }
}

/** The tools the admin MCP offers under the current config. */
export function mcpTools(app: App) {
  const ro = app.config.current.admin_mcp.read_only
  return ADMIN_TOOLS.filter((t) => t.scope === 'both' && (!ro || t.readOnly))
}

export function registerMcp(f: FastifyInstance, app: App): void {
  f.post('/mcp/admin', async (req, reply) => {
    if (!app.config.current.admin_mcp.enabled) return reply.code(404).send({ jsonrpc: '2.0', error: { code: -32601, message: 'the admin MCP is off' }, id: null })
    const token = getSetting(app.db, SETTING.adminMcpToken) ?? ''
    const given = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
    if (!token || !secretEquals(given, token)) return reply.code(401).send({ jsonrpc: '2.0', error: { code: -32001, message: 'unauthorized' }, id: null })
    await serve(req, reply, () => {
      const server = new McpServer({ name: 'store-note', version: VERSION }, { instructions: INSTRUCTIONS })
      for (const t of mcpTools(app)) {
        server.registerTool(t.name, { title: t.title, description: t.description, inputSchema: t.schema.shape, annotations: { readOnlyHint: !!t.readOnly } }, async (input: Record<string, unknown>) => {
          try {
            return text(asText(await t.run(app, input as never, 'admin MCP')))
          } catch (err) {
            return text((err as Error).message, true)
          }
        })
      }
      return server
    })
  })
  f.get('/mcp/admin', async (_req, reply) => reply.code(405).send({ error: 'POST only (stateless Streamable HTTP)' }))
}
