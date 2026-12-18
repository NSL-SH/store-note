import type { FastifyInstance } from 'fastify'
import { z } from 'zod/v3'
import type { App } from '../context.js'
import { factsMarkdown } from '../gather/render.js'
import { ActionError, edit, regenerate, releaseDetail, skip } from '../releases/actions.js'
import { summarizeUsage } from '../usage/index.js'

const STATES = ['pending', 'gathering', 'writing', 'checking', 'retry', 'ready', 'published', 'needs-attention', 'skipped', 'already-released'] as const

export function listReleases(app: App, q: { state?: string; app?: string; limit?: number; before?: number }) {
  const where: string[] = []
  const args: unknown[] = []
  if (q.state === 'active') where.push("state IN ('pending','gathering','writing','checking','retry')")
  else if (q.state) {
    where.push('state = ?')
    args.push(q.state)
  }
  if (q.app) {
    where.push('lower(app) LIKE ?')
    args.push(`%${q.app.toLowerCase()}%`)
  }
  if (q.before) {
    where.push('id < ?')
    args.push(q.before)
  }
  return app.db
    .prepare(
      `SELECT r.*, (SELECT substr(body, 1, 400) FROM revisions v WHERE v.release_id = r.id AND v.n = r.current_rev) AS excerpt
       FROM releases r ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.id DESC LIMIT ?`,
    )
    .all(...args, Math.min(q.limit ?? 100, 500))
}

const by = (req: { headers: Record<string, unknown> }) => {
  // AppShield forwards the signed-in user; without it (local dev) the actor is "a person".
  const u = req.headers['remote-user'] ?? req.headers['x-forwarded-user'] ?? req.headers['x-auth-request-user']
  return typeof u === 'string' && u ? u.slice(0, 80) : 'a person'
}

export function registerReleaseRoutes(f: FastifyInstance, app: App): void {
  f.get('/api/v1/releases', async (req) =>
    listReleases(app, z.object({ state: z.string().optional(), app: z.string().optional(), limit: z.coerce.number().int().optional(), before: z.coerce.number().int().optional() }).parse(req.query)),
  )
  f.get('/api/v1/releases/counts', async () => {
    const rows = app.db.prepare('SELECT state, COUNT(*) AS n FROM releases GROUP BY state').all() as { state: string; n: number }[]
    return Object.fromEntries(STATES.map((s) => [s, rows.find((r) => r.state === s)?.n ?? 0]))
  })
  f.get('/api/v1/releases/:id', async (req, reply) => {
    const d = releaseDetail(app, Number((req.params as { id: string }).id))
    if (!d) return reply.code(404).send({ error: 'no such release' })
    return { ...d, facts: d.facts ? { ...d.facts, markdown: factsMarkdown(d.facts.facts) } : null }
  })

  const act = async (reply: { code(n: number): { send(b: unknown): unknown } }, fn: () => unknown) => {
    try {
      return fn()
    } catch (err) {
      if (err instanceof ActionError) return reply.code(409).send({ error: err.message })
      throw err
    }
  }
  f.post('/api/v1/releases/:id/regenerate', async (req, reply) => {
    const b = z.object({ instruction: z.string().max(4000).optional() }).parse(req.body ?? {})
    return act(reply, () => regenerate(app, Number((req.params as { id: string }).id), b.instruction ?? null, by(req)))
  })
  f.post('/api/v1/releases/:id/skip', async (req, reply) => {
    const b = z.object({ reason: z.string().max(2000) }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'a reason is required' })
    return act(reply, () => skip(app, Number((req.params as { id: string }).id), b.data.reason, by(req)))
  })
  f.post('/api/v1/releases/:id/edit', async (req, reply) => {
    const b = z.object({ body: z.string().min(1).max(125_000) }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'a body is required' })
    return act(reply, () => edit(app, Number((req.params as { id: string }).id), b.data.body, by(req)))
  })

  f.get('/api/v1/usage', async (req) => summarizeUsage(app.db, z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query).days))

  f.get('/api/v1/protocol', async () => {
    const p = app.protocol.read()
    return { text: p.text, body: p.body, frontmatter: p.frontmatter, head: p.head, sha256: p.sha256, log: app.protocol.entries().slice(0, 100) }
  })
  f.get('/api/v1/protocol/revisions/:sha', async (req, reply) => {
    const t = app.protocol.revision((req.params as { sha: string }).sha)
    return t === null ? reply.code(404).send({ error: 'no such revision' }) : { text: t }
  })
  f.put('/api/v1/protocol', async (req, reply) => {
    const b = z.object({ body: z.string().min(1).max(200_000), why: z.string().max(500).default('') }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'a body is required' })
    try {
      const p = app.protocol.saveBody(b.data.body, by(req), b.data.why || 'edited in the UI')
      return { sha256: p.sha256 }
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message })
    }
  })
  f.post('/api/v1/protocol/restore', async (req, reply) => {
    const b = z.object({ sha256: z.string() }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'sha256 is required' })
    try {
      return { sha256: app.protocol.restore(b.data.sha256, by(req)).sha256 }
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message })
    }
  })
}
