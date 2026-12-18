import { createHmac } from 'node:crypto'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { registerHooks, verify } from './hooks/index.js'
import { pendingCommits } from './intake/record.js'
import { testApp } from './testing.js'

const sign = (secret: string, body: string) => 'sha256=' + createHmac('sha256', secret).update(body).digest('hex')

async function setup() {
  const app = testApp()
  app.db.prepare("UPDATE origins SET watermark_sha = 'b0'").run()
  const polled: string[] = []
  const f = Fastify()
  registerHooks(f, app, async (id) => polled.push(id))
  await f.ready()
  return { app, f, polled, secret: app.secrets.webhookSecret() }
}

const push = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    ref: 'refs/heads/main',
    before: 'b0',
    after: 'c2',
    repository: { full_name: 'Yundera/AppStore' },
    commits: [
      { id: 'c1', message: 'one', author: { name: 'W' }, modified: ['Apps/A/docker-compose.yml'] },
      { id: 'c2', message: 'two', author: { name: 'W' }, added: ['Apps/B/docker-compose.yml'] },
    ],
    ...over,
  })

describe('push webhook', () => {
  it('verify is HMAC-SHA256 with the sha256= prefix', () => {
    expect(verify('s', Buffer.from('x'), sign('s', 'x'))).toBe(true)
    expect(verify('s', Buffer.from('x'), sign('t', 'x'))).toBe(false)
    expect(verify('s', Buffer.from('x'), undefined)).toBe(false)
  })

  it('refuses a bad signature and opens an alert', async () => {
    const { f, app } = await setup()
    const r = await f.inject({ method: 'POST', url: '/hooks/github', headers: { 'content-type': 'application/json', 'x-github-event': 'push', 'x-hub-signature-256': 'sha256=00' }, payload: push() })
    expect(r.statusCode).toBe(401)
    expect(pendingCommits(app.db)).toHaveLength(0)
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE key = 'intake.hook-signature'").get()).toEqual({ n: 1 })
  })

  it('records a trusted push and moves the watermark', async () => {
    const { f, app, secret } = await setup()
    const body = push()
    const r = await f.inject({ method: 'POST', url: '/hooks/github', headers: { 'content-type': 'application/json', 'x-github-event': 'push', 'x-hub-signature-256': sign(secret, body) }, payload: body })
    expect(r.statusCode).toBe(200)
    expect(pendingCommits(app.db).map((c) => [c.sha, c.via])).toEqual([['c1', 'hook'], ['c2', 'hook']])
    expect(app.db.prepare("SELECT watermark_sha FROM origins WHERE id = 'yundera'").get()).toEqual({ watermark_sha: 'c2' })
  })

  it('hands a push that does not follow the watermark (or a forced one) to the poll', async () => {
    const { f, app, secret, polled } = await setup()
    for (const body of [push({ before: 'zz' }), push({ forced: true })]) {
      await f.inject({ method: 'POST', url: '/hooks/github', headers: { 'content-type': 'application/json', 'x-github-event': 'push', 'x-hub-signature-256': sign(secret, body) }, payload: body })
    }
    expect(polled).toEqual(['yundera', 'yundera'])
    expect(pendingCommits(app.db)).toHaveLength(0)
  })

  it('ignores another branch or repository', async () => {
    const { f, app, secret } = await setup()
    const body = push({ ref: 'refs/heads/dev' })
    const r = await f.inject({ method: 'POST', url: '/hooks/github', headers: { 'content-type': 'application/json', 'x-github-event': 'push', 'x-hub-signature-256': sign(secret, body) }, payload: body })
    expect(r.statusCode).toBe(202)
    expect(pendingCommits(app.db)).toHaveLength(0)
  })
})
