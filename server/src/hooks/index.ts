import { createHmac, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { App } from '../context.js'
import { now } from '../db/index.js'
import { logEvent } from '../events.js'
import { closeAlert, openAlert } from '../alerts/index.js'
import { recordCommits, type CommitInfo } from '../intake/record.js'
import { originByRepo } from '../origins/index.js'

/** HMAC-SHA256 over the raw body, as GitHub signs it (`sha256=<hex>`). Lamplighter's verify. */
export function verify(secret: string, body: Buffer, signature: string | undefined): boolean {
  if (!signature?.startsWith('sha256=')) return false
  const want = Buffer.from(createHmac('sha256', secret).update(body).digest('hex'))
  const got = Buffer.from(signature.slice('sha256='.length))
  return want.length === got.length && timingSafeEqual(want, got)
}

interface PushPayload {
  ref?: string
  before?: string
  after?: string
  forced?: boolean
  deleted?: boolean
  repository?: { full_name?: string }
  commits?: { id: string; message: string; timestamp?: string; author?: { name?: string }; added?: string[]; modified?: string[]; removed?: string[] }[]
}

/** More commits than this, or a forced push: the poll path lists them rather than trusting the payload (§5.1). */
const MAX_TRUSTED = 20

/**
 * `POST /hooks/github` (architecture §5.1). Open past the gate (ALLOWED_PATHS=hooks), so the
 * signature is the authentication: an unsigned or wrongly signed body is refused before it is read.
 */
export function registerHooks(f: FastifyInstance, app: App, pollNow: (originId: string) => Promise<unknown>): void {
  void f.register(async (scope) => {
    // The raw body is needed for the signature; scoped to this plugin so other routes parse JSON as usual.
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))
    scope.post('/hooks/github', async (req, reply) => {
      const raw = req.body as Buffer
      if (!Buffer.isBuffer(raw) || !verify(app.secrets.webhookSecret(), raw, req.headers['x-hub-signature-256'] as string | undefined)) {
        openAlert(app.db, 'intake.hook-signature', 'A webhook arrived with a bad signature', `From ${req.ip} at ${now()}. Check the secret in the repository's webhook against Settings.`)
        return reply.code(401).send({ error: 'bad signature' })
      }
      closeAlert(app.db, 'intake.hook-signature', 'a correctly signed webhook arrived')
      const event = req.headers['x-github-event']
      if (event === 'ping') return { ok: true, pong: true }
      if (event !== 'push') return reply.code(202).send({ ignored: `event ${String(event)}` })
      let p: PushPayload
      try {
        p = JSON.parse(raw.toString('utf8')) as PushPayload
      } catch {
        return reply.code(400).send({ error: 'body is not JSON' })
      }
      const repo = p.repository?.full_name ?? ''
      const ref = (p.ref ?? '').replace(/^refs\/heads\//, '')
      const origins = originByRepo(app.db, app.config.current.origins, repo).filter((o) => o.ref === ref)
      if (!origins.length || p.deleted) {
        logEvent(app.db, { code: 'HOOK_IGNORED', message: `push to ${repo}@${ref}: no store follows it` })
        return reply.code(202).send({ ignored: `${repo}@${ref} is not a configured store` })
      }
      for (const o of origins) {
        app.db.prepare('UPDATE origins SET last_hook_at = ? WHERE id = ?').run(now(), o.id)
        const commits = p.commits ?? []
        const trusted = !p.forced && commits.length > 0 && commits.length <= MAX_TRUSTED && !!o.watermark_sha && p.before === o.watermark_sha
        if (!trusted) {
          void pollNow(o.id).catch(() => {})
          continue
        }
        // The parent is left for detect to read from GitHub: a push's commit list is not a chain
        // when it carries a merge.
        const infos: CommitInfo[] = commits.map((c) => ({
          sha: c.id,
          parent: null,
          message: c.message,
          author: c.author?.name ?? 'unknown',
          committed_at: c.timestamp ?? null,
          files: [...(c.added ?? []), ...(c.modified ?? []), ...(c.removed ?? [])],
        }))
        const added = recordCommits(app.db, o.id, infos, 'hook', p.after)
        logEvent(app.db, { code: 'COMMITS_RECORDED', subject: o.id, message: `${added} commit(s) from a push webhook` })
        app.kick()
      }
      return { ok: true }
    })
  })
}
