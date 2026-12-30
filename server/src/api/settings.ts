import type { FastifyInstance } from 'fastify'
import { z } from 'zod/v3'
import { closeAlert } from '../alerts/index.js'
import { adminMcpSchema, checkSchema, gatherSchema, inferenceSchema, intakeSchema, originSchema, publishSchema, writerSchema } from '../config/index.js'
import type { App } from '../context.js'
import { logEvent } from '../events.js'
import { GitHubError, forgetTokenExpiry } from '../github/http.js'
import { syncOrigins } from '../origins/index.js'
import { ActionError } from '../releases/actions.js'
import { publishAllReady, publishNow, setArmed, unpublish } from '../publish/index.js'
import { SETTING, getSetting, masked, setSetting } from '../settings.js'
import { recheckToken } from '../status/watch.js'

/**
 * Settings and the person-only publishing actions (architecture §8.1). Arming, the token, the
 * webhook secret and Unpublish exist only here: the chat and the admin MCP have no way to them.
 */

const by = (req: { headers: Record<string, unknown> }) => {
  const u = req.headers['remote-user'] ?? req.headers['x-forwarded-user']
  return typeof u === 'string' && u ? u.slice(0, 80) : 'a person'
}

/** The config sections Settings may change, and what each accepts. */
const SECTIONS = {
  intake: intakeSchema.partial(),
  gather: gatherSchema.partial(),
  inference: inferenceSchema.partial(),
  writer: writerSchema.partial(),
  check: checkSchema.partial(),
  publish: publishSchema.omit({ armed: true }).partial(),
  admin_mcp: adminMcpSchema.partial(),
} as const

export function registerSettingsRoutes(f: FastifyInstance, app: App): void {
  f.get('/api/v1/settings', async () => {
    const c = app.config.current
    return {
      config: c,
      callback_url: c.callback_url,
      webhook: { path: '/hooks/github', secret: masked(app.secrets.webhookSecret()) },
      token: { set: !!app.secrets.githubToken(), masked: masked(app.secrets.githubToken()) },
      inference_bearer: masked(getSetting(app.db, SETTING.inferenceBearer)),
      admin_mcp_token: masked(getSetting(app.db, SETTING.adminMcpToken)),
    }
  })

  /** Who the token is and whether it can publish on each store: a few GitHub reads, on request. */
  f.get('/api/v1/settings/token/check', async () => {
    if (!app.secrets.githubToken()) return { set: false }
    try {
      const me = await app.github.whoami()
      const stores = await Promise.all(
        app.config.current.origins.map(async (o) => {
          try {
            return { id: o.id, repo: o.repo, can_push: await app.github.canPush(o.repo) }
          } catch (err) {
            return { id: o.id, repo: o.repo, can_push: false, error: (err as Error).message }
          }
        }),
      )
      if (stores.every((s) => s.can_push)) closeAlert(app.db, 'github.token', 'the token can publish on every store')
      return { set: true, login: me?.login ?? null, stores }
    } catch (err) {
      return { set: true, error: err instanceof GitHubError ? err.message : String(err) }
    }
  })
  f.put('/api/v1/settings/token', async (req, reply) => {
    const b = z.object({ token: z.string().trim().max(400) }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'token is required' })
    app.secrets.setGithubToken(b.data.token || null)
    forgetTokenExpiry()
    recheckToken(app)
    app.kick()
    logEvent(app.db, { level: 'warn', code: 'TOKEN_CHANGED', message: `GitHub token ${b.data.token ? 'replaced' : 'removed'} by ${by(req)}` })
    return { set: !!b.data.token }
  })

  f.get('/api/v1/settings/webhook-secret', async () => ({ secret: app.secrets.webhookSecret() }))
  f.post('/api/v1/settings/webhook-secret/rotate', async (req) => {
    const secret = app.secrets.rotateWebhookSecret()
    logEvent(app.db, { level: 'warn', code: 'WEBHOOK_SECRET_ROTATED', message: `webhook secret rotated by ${by(req)}: update it on every store's webhook` })
    return { secret }
  })

  f.put('/api/v1/settings/inference-bearer', async (req) => {
    const b = z.object({ bearer: z.string().trim().max(2000) }).parse(req.body)
    setSetting(app.db, SETTING.inferenceBearer, b.bearer || null)
    return { set: !!b.bearer }
  })
  f.post('/api/v1/settings/probe', async () => {
    const r = await app.driver().probe()
    if (r.ok) closeAlert(app.db, 'agent.unreachable', 'probe answered')
    return r
  })

  f.put('/api/v1/settings/armed', async (req, reply) => {
    const b = z.object({ armed: z.boolean() }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'armed: true or false' })
    return setArmed(app, b.data.armed, by(req))
  })

  f.patch('/api/v1/settings/:section', async (req, reply) => {
    const section = (req.params as { section: string }).section as keyof typeof SECTIONS
    const schema = SECTIONS[section]
    if (!schema) return reply.code(404).send({ error: `no settings section "${section}"` })
    const b = (schema as z.ZodTypeAny).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: b.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') })
    try {
      const c = app.config.update([section], b.data as Record<string, unknown>)
      logEvent(app.db, { code: 'SETTINGS_CHANGED', message: `${section} changed by ${by(req)}: ${Object.keys(b.data as object).join(', ')}` })
      return c
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message })
    }
  })
  f.put('/api/v1/settings/callback-url', async (req, reply) => {
    const b = z.object({ url: z.string().url() }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'a URL is required' })
    return app.config.setRoot('callback_url', b.data.url.replace(/\/$/, ''))
  })
  f.put('/api/v1/settings/origins', async (req, reply) => {
    const b = z.array(originSchema).max(20).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: b.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') })
    try {
      const c = app.config.setOrigins(b.data)
      syncOrigins(app.db, c.origins)
      logEvent(app.db, { code: 'STORES_CHANGED', message: `stores set to ${c.origins.map((o) => `${o.id}=${o.repo}@${o.ref}`).join(', ') || 'none'} by ${by(req)}` })
      app.kick()
      return c
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message })
    }
  })

  // ── publishing actions (person only) ──────────────────────────────────────────────────
  const act = async (reply: { code(n: number): { send(b: unknown): unknown } }, fn: () => Promise<unknown>) => {
    try {
      return await fn()
    } catch (err) {
      if (err instanceof ActionError) return reply.code(409).send({ error: err.message })
      throw err
    }
  }
  f.post('/api/v1/releases/:id/publish', async (req, reply) => act(reply, () => publishNow(app, Number((req.params as { id: string }).id), by(req))))
  f.post('/api/v1/releases/publish-all', async (req, reply) => act(reply, () => publishAllReady(app, by(req))))
  f.post('/api/v1/releases/:id/unpublish', async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    const b = z.object({ confirm: z.string() }).safeParse(req.body)
    const tag = (app.db.prepare('SELECT tag FROM releases WHERE id = ?').get(id) as { tag: string } | undefined)?.tag
    if (!tag) return reply.code(404).send({ error: 'no such release' })
    if (!b.success || b.data.confirm !== tag) return reply.code(400).send({ error: `type the tag (${tag}) to confirm` })
    return act(reply, () => unpublish(app, id, by(req)))
  })
}
