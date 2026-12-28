import type { FastifyInstance } from 'fastify'
import { z } from 'zod/v3'
import { weeklySchema } from '../config/index.js'
import type { App } from '../context.js'
import { logEvent } from '../events.js'
import { GhostError, KEY_SHAPE } from '../ghost/client.js'
import { ActionError } from '../releases/actions.js'
import { masked } from '../settings.js'
import { ghost, listArticles, nextSlot, preview, retryNow, scheduleChanged, sendDraft } from '../weekly/index.js'

/** The weekly Ghost article (architecture §5.9). A person's, like publishing: no tool reaches it. */

const by = (req: { headers: Record<string, unknown> }) => {
  const u = req.headers['remote-user'] ?? req.headers['x-forwarded-user']
  return typeof u === 'string' && u ? u.slice(0, 80) : 'a person'
}

export function registerWeeklyRoutes(f: FastifyInstance, app: App): void {
  f.get('/api/v1/weekly', async () => ({
    config: app.config.current.weekly,
    key: { set: !!app.secrets.ghostKey(), masked: masked(app.secrets.ghostKey()) },
    time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    next_at: nextSlot(app)?.toISOString() ?? null,
    articles: listArticles(app).map(({ html: _html, release_ids, ...a }) => ({ ...a, count: (JSON.parse(release_ids) as number[]).length })),
  }))

  f.get('/api/v1/weekly/preview', async () => {
    const p = preview(app)
    return { count: p.count, title: p.article?.title ?? null, excerpt: p.article?.excerpt ?? null, markdown: p.article?.markdown ?? null }
  })

  f.put('/api/v1/weekly', async (req, reply) => {
    const b = weeklySchema.partial().safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: b.error.issues.map((i) => i.message).join('; ') })
    const was = app.config.current.weekly
    const next = { ...was, ...b.data }
    if (next.enabled && !next.url) return reply.code(400).send({ error: 'set the Ghost address first' })
    if (next.enabled && !app.secrets.ghostKey()) return reply.code(400).send({ error: 'set the Ghost Admin API key first' })
    // The key belongs to one site: a new address must not be handed the old one.
    const moved = b.data.url !== undefined && b.data.url !== was.url && !!was.url
    if (moved) app.secrets.setGhostKey(null)
    if ((next.enabled && !was.enabled) || next.day !== was.day || next.hour !== was.hour) scheduleChanged(app)
    app.config.update(['weekly'], { ...b.data, ...(moved ? { enabled: false } : {}) })
    logEvent(app.db, { level: 'warn', code: 'WEEKLY_CHANGED', message: `weekly article changed by ${by(req)}: ${Object.entries(b.data).map(([k, v]) => `${k}=${v}`).join(', ')}` })
    retryNow(app)
    return { key_removed: moved }
  })

  f.put('/api/v1/weekly/key', async (req, reply) => {
    const b = z.object({ key: z.string().trim().refine((k) => k === '' || KEY_SHAPE.test(k), 'an Admin API key looks like id:secret (24 and 64 characters); the Content API key does not work') }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: b.error.issues[0]?.message ?? 'key is required' })
    app.secrets.setGhostKey(b.data.key || null)
    if (!b.data.key) app.config.update(['weekly'], { enabled: false })
    logEvent(app.db, { level: 'warn', code: 'GHOST_KEY_CHANGED', message: `Ghost key ${b.data.key ? 'replaced' : 'removed'} by ${by(req)}` })
    retryNow(app)
    return { set: !!b.data.key }
  })

  const act = async (reply: { code(n: number): { send(b: unknown): unknown } }, fn: () => Promise<unknown>) => {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof ActionError || err instanceof GhostError) return reply.code(409).send({ error: err.message })
      throw err
    }
  }
  f.get('/api/v1/weekly/check', async (_req, reply) => act(reply, () => ghost(app).check()))
  f.post('/api/v1/weekly/draft', async (req, reply) => act(reply, () => sendDraft(app, by(req))))
}
