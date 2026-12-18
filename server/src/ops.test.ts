import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { registerStatus } from './api/status.js'
import { messages, runTurn, confirm } from './chat/index.js'
import { createFakeDriver } from './inference/fake.js'
import { mcpTools, registerMcp } from './mcp/index.js'
import { SETTING, setSetting } from './settings.js'
import { probeAgent } from './status/index.js'
import { testApp } from './testing.js'
import { ADMIN_TOOLS } from './tools/admin.js'

const release = (app: ReturnType<typeof testApp>, state = 'needs-attention') =>
  app.db
    .prepare("INSERT INTO releases (origin, app, version, tag, commit_sha, kind, state, reason, created_at, updated_at) VALUES ('yundera', 'Demo', '1.1.0', 'demo-v1.1.0', 'c1', 'bump', ?, 'the note failed its check twice', '', '')")
    .run(state).lastInsertRowid as number

describe('chat (§8.2)', () => {
  it('runs one tool per round and answers from its result', async () => {
    let round = 0
    const driver = createFakeDriver({
      answers: (prompt) => {
        round++
        if (round === 1) return '{"say": "", "call": {"tool": "list_releases", "input": {"state": "needs-attention"}}}'
        expect(prompt).toContain('[tool list_releases result]')
        expect(prompt).toContain('demo-v1.1.0')
        return 'Sure. {"say": "Demo v1.1.0 needs attention: the note failed its check twice.", "call": null}'
      },
    })
    const app = testApp({}, {}, driver)
    release(app)
    const out = await runTurn(app, 'what needs me?')
    expect(out.map((m) => m.role)).toEqual(['user', 'tool', 'assistant'])
    expect(out.at(-1)!.content).toMatch(/failed its check twice/)
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM usage WHERE kind = 'chat'").get()).toEqual({ n: 2 })
  })

  it('an unknown tool or a bad input is reported back to the model, not run', async () => {
    let round = 0
    const app = testApp({}, {}, createFakeDriver({
      answers: () => (++round === 1 ? '{"call": {"tool": "publish_release", "input": {"id": 1}}}' : round === 2 ? '{"call": {"tool": "skip_release", "input": {"id": "x"}}}' : '{"say": "I cannot publish: a person does that on the Release page.", "call": null}'),
    }))
    const out = await runTurn(app, 'publish demo')
    expect(out[1]!.content).toMatch(/no tool named publish_release/)
    expect(out[2]!.content).toMatch(/bad input/)
    expect(messages(app).at(-1)!.content).toMatch(/a person does that/)
  })

  it('a reply that is not JSON is shown as is; confirm refuses what was never proposed', async () => {
    const app = testApp({}, {}, createFakeDriver({ answers: () => 'plain words' }))
    expect((await runTurn(app, 'hi')).at(-1)!.content).toBe('plain words')
    await expect(confirm(app, 1, 'x')).rejects.toThrow(/nothing to confirm/)
  })
})

describe('admin MCP (§8.3)', () => {
  const rpc = (f: ReturnType<typeof Fastify>, body: object, token = 'secret-token-123') =>
    f.inject({ method: 'POST', url: '/mcp/admin', headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' }, payload: { jsonrpc: '2.0', id: 1, ...body } })

  it('needs the bearer, lists the tools, and runs one', async () => {
    const app = testApp()
    setSetting(app.db, SETTING.adminMcpToken, 'secret-token-123')
    release(app)
    const f = Fastify()
    registerMcp(f, app)
    expect((await rpc(f, { method: 'tools/list' }, 'wrong')).statusCode).toBe(401)
    const list = JSON.parse((await rpc(f, { method: 'tools/list' })).body)
    expect(list.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(ADMIN_TOOLS.filter((t) => t.scope === 'both').map((t) => t.name).sort())
    const call = JSON.parse((await rpc(f, { method: 'tools/call', params: { name: 'list_releases', arguments: {} } })).body)
    expect(call.result.content[0].text).toContain('demo-v1.1.0')
  })

  it('read_only keeps the read tools; enabled: false turns it off', async () => {
    const app = testApp()
    setSetting(app.db, SETTING.adminMcpToken, 'secret-token-123')
    app.config.update(['admin_mcp'], { read_only: true })
    expect(mcpTools(app).every((t) => t.readOnly)).toBe(true)
    expect(mcpTools(app).map((t) => t.name)).not.toContain('run_commit')
    app.config.update(['admin_mcp'], { enabled: false })
    const f = Fastify()
    registerMcp(f, app)
    expect((await rpc(f, { method: 'tools/list' })).statusCode).toBe(404)
  })
})

describe('status probe (§8.4)', () => {
  it('/status/health is 200 when clear, 503 with counts only otherwise', async () => {
    const app = testApp()
    const f = Fastify()
    registerStatus(f, app.db)
    expect((await f.inject('/status/health')).statusCode).toBe(200)
    release(app)
    const r = await f.inject('/status/health')
    expect(r.statusCode).toBe(503)
    expect(r.json()).toEqual({ ok: false, alerts: 0, needs_attention: 1 })
    expect(r.body).not.toContain('Demo')
  })

  it('a failing agent probe opens an alert, and the probe turns 503; an answer closes it', async () => {
    const down = testApp({}, {}, createFakeDriver({ probe: false }))
    const f = Fastify()
    registerStatus(f, down.db)
    expect((await probeAgent(down)).ok).toBe(false)
    expect((await f.inject('/status/health')).json()).toMatchObject({ ok: false, alerts: 1 })
    ;(down as { driver: () => unknown }).driver = () => createFakeDriver()
    await probeAgent(down)
    expect((await f.inject('/status/health')).statusCode).toBe(200)
  })
})
