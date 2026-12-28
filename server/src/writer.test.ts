import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { registerWs } from './api/ws.js'
import { checkBody } from './check/index.js'
import { gather, matchBefore } from './gather/index.js'
import { parseCompose } from './detect/compose.js'
import { componentsTable } from './gather/render.js'
import { createFakeDriver, type FakeScript } from './inference/fake.js'
import type { GhCommit, GitHubClient } from './github/client.js'
import { recordCommits } from './intake/record.js'
import { getRelease } from './releases/index.js'
import { compose, testApp } from './testing.js'
import { toolSpecs, WORKSPACE_TOOLS } from './tools/workspace.js'
import { writeRelease } from './writer/index.js'
import { writeNotes } from './replay-stages.js'
import { InferenceError } from './inference/types.js'

const before = compose({ image: 'x/app:1.0.0', extra: { db: 'postgres:16.1' } })
const after = compose({ image: 'x/app:1.1.0', extra: { db: 'postgres:16.2' } })

const github: Partial<GitHubClient> = {
  fileAt: async (_r, path, ref) => (path.endsWith('docker-compose.yml') ? (ref === 'c1' ? after : before) : null),
  commit: async () => ({ sha: 'c1', commit: { message: 'Demo: 1.1.0', author: { name: 'W', date: '2026-12-18T00:00:00Z' } }, parents: [{ sha: 'p1' }], files: [] }) as GhCommit,
  matchingTags: async () => [],
  releases: async () => [{ tag_name: 'v1.1.0', name: 'v1.1.0', body: 'Fixes the thing.', html_url: 'https://github.com/o/app/releases/tag/v1.1.0', published_at: null, prerelease: false, draft: false }],
  tags: async () => [],
  releaseByTag: async () => null,
}

function setup(driver = createFakeDriver()) {
  const app = testApp(github, {}, driver)
  writeFileSync(join(app.dir, 'sources.yaml'), 'x/app:\n  repo: o/app\n')
  recordCommits(app.db, 'yundera', [{ sha: 'c1', parent: 'p1', message: 'Demo: 1.1.0', author: 'W', committed_at: null, files: [] }], 'poll')
  const r = app.db
    .prepare("INSERT INTO releases (origin, app, version, old_version, tag, commit_sha, kind, state, created_at, updated_at) VALUES ('yundera', 'Demo', '1.1.0', '1.0.0', 'demo-v1.1.0', 'c1', 'bump', 'pending', '', '')")
    .run()
  return { app, id: Number(r.lastInsertRowid) }
}

/** A scripted model: reads the table through the tools and finishes with `make(table)`. */
const writes =
  (...bodies: ((table: string) => string)[]): FakeScript =>
  async (req) => {
    const table = await req.exec('get_facts', { part: 'components_table' })
    const make = bodies.length > 1 ? bodies.shift()! : bodies[0]!
    await req.exec('finish', { body: make(table) })
  }

const good = (table: string) => `## Demo v1.1.0\n\n**Update from v1.0.0 to v1.1.0: fixes.**\n\n### What's new\n- Fixes the thing.\n\n### Updated Components\n${table}\n\n### Migration Notes\n- No migration required.\n\n### Links\n- [Upstream](https://github.com/o/app/releases/tag/v1.1.0)\n`

describe('facts', () => {
  it('compute the components table: moved components, before and after', async () => {
    const { app, id } = setup()
    const { facts } = await gather(app, getRelease(app.db, id)!)
    expect(componentsTable(facts)).toContain('| app | `x/app` | `1.0.0` | `1.1.0` |')
    expect(componentsTable(facts)).toContain('`16.2`')
    expect(facts.sources).toEqual([expect.objectContaining({ repo: 'o/app', via: 'sources.yaml' })])
    expect(facts.upstream[0]!.releases.map((r) => r.tag)).toEqual(['v1.1.0'])
  })
})

describe('matchBefore: which earlier service a component continues', () => {
  const c = (services: Record<string, string>) => parseCompose('services:\n' + Object.entries(services).map(([s, i]) => `  ${s}:\n    image: ${i}\n`).join(''))
  const pairs = (after: Record<string, string>, before: Record<string, string>) =>
    Object.fromEntries([...matchBefore(c(after), c(before))].map(([s, b]) => [s, `${b.service} ${b.image.tag}`]))

  it('a service name reused for another image is not its earlier version (Seafile)', () => {
    expect(
      pairs(
        { seafile: 'seafileltd/seafile-mc:13.0.32', 'seafile-router': 'nginx:1.31.11-alpine' },
        { seafile: 'caddy:2.9-alpine', 'seafile-app': 'seafileltd/seafile-mc:13.0.12' },
      ),
    ).toEqual({ seafile: 'seafile-app 13.0.12' })
  })
  it('a move to another registry keeps its earlier version', () => {
    expect(pairs({ ts: 'ghcr.io/tailscale/tailscale:v2' }, { ts: 'tailscale/tailscale:v1' })).toEqual({ ts: 'ts v1' })
  })
  it('the same service wins over another one on the same image, and none is used twice', () => {
    expect(pairs({ b: 'x/app:2', a: 'x/app:2', c: 'x/app:2' }, { a: 'x/app:1.0', b: 'x/app:1.1' })).toEqual({ a: 'a 1.0', b: 'b 1.1' })
  })
})

describe('facts: a replaced service', () => {
  it('lists the replaced image as removed and the renamed one with its real earlier tag', async () => {
    const was = 'services:\n  demo:\n    image: caddy:2.9-alpine\n  demo-app:\n    image: x/app:1.0.0\n'
    const is = 'services:\n  demo:\n    image: x/app:1.1.0\nx-compose-app:\n  id: demo\n  main: demo\n  version: 1.1.0\n'
    const { app, id } = setup()
    app.github.fileAt = async (_r, path, ref) => (path.endsWith('docker-compose.yml') ? (ref === 'c1' ? is : was) : null)
    const { facts } = await gather(app, getRelease(app.db, id)!)
    expect(facts.components.map((x) => [x.service, x.image, x.before, x.after])).toEqual([
      ['demo', 'x/app', '1.0.0', '1.1.0'],
      ['demo', 'caddy', '2.9-alpine', null],
    ])
  })
})

describe('check (§5.5)', () => {
  it('passes a note that follows the protocol, and names what a bad one misses', async () => {
    const { app, id } = setup()
    const { facts } = await gather(app, getRelease(app.db, id)!)
    const fm = app.protocol.read().frontmatter
    expect(checkBody(good(componentsTable(facts)), facts, fm, { min_chars: 200, max_chars: 20000 })).toEqual({ ok: true, problems: [] })
    const bad = checkBody('## Demo\n\nSee http://example.com <script>x</script> ghp_' + 'a'.repeat(36), facts, fm, { min_chars: 200, max_chars: 20000 })
    expect(bad.problems.join('\n')).toMatch(/at least 200/)
    expect(bad.problems.join('\n')).toMatch(/Updated Components" section is missing/)
    expect(bad.problems.join('\n')).toMatch(/version 1.1.0/)
    expect(bad.problems.join('\n')).toMatch(/plain http/)
    expect(bad.problems.join('\n')).toMatch(/<script>/)
    expect(bad.problems.join('\n')).toMatch(/looks like a secret/)
  })
})

describe('writeRelease', () => {
  it('fake driver: facts → session → check → ready, with a revision', async () => {
    const { app, id } = setup()
    const r = await writeRelease(app, id)
    expect(r).toMatchObject({ state: 'ready', current_rev: 1, attempts: 0 })
    const rev = app.db.prepare('SELECT body, check_json FROM revisions WHERE release_id = ?').get(id) as { body: string; check_json: string }
    expect(JSON.parse(rev.check_json)).toEqual({ ok: true, problems: [] })
    expect(app.db.prepare("SELECT kind, outcome FROM sessions WHERE release_id = ?").all(id)).toEqual([{ kind: 'write', outcome: 'finished' }])
    expect(app.db.prepare('SELECT COUNT(*) AS n FROM usage WHERE release_id = ?').get(id)).toEqual({ n: 1 })
  })

  it('a failed check gets one repair turn', async () => {
    const { app, id } = setup(createFakeDriver({ script: writes(() => '## Demo\n\ntoo short', good) }))
    const r = await writeRelease(app, id)
    expect(r).toMatchObject({ state: 'ready', current_rev: 2 })
    expect(app.db.prepare('SELECT kind FROM sessions WHERE release_id = ? ORDER BY started_at').all(id).map((x) => (x as { kind: string }).kind)).toEqual(['write', 'repair'])
  })

  it('failing twice goes to a person', async () => {
    const { app, id } = setup(createFakeDriver({ script: writes(() => 'nope') }))
    const r = await writeRelease(app, id)
    expect(r.state).toBe('needs-attention')
    expect(r.reason).toMatch(/failed its check twice/)
  })

  it('an agent outage is a free retry with backoff (invariant 5)', async () => {
    const { app, id } = setup(createFakeDriver({ fail: 'busy' }))
    const r = await writeRelease(app, id)
    expect(r).toMatchObject({ state: 'retry', attempts: 0 })
    expect(Date.parse(r.next_try_at!)).toBeGreaterThan(Date.now())
  })

  it('an unreachable agent opens an alert', async () => {
    const { app, id } = setup(createFakeDriver({ fail: 'missing' }))
    await writeRelease(app, id)
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE key = 'agent.unreachable' AND closed_at IS NULL").get()).toEqual({ n: 1 })
  })

  it('cannot goes to a person; no finish spends an attempt', async () => {
    const a = setup(createFakeDriver({ script: async (req) => void (await req.exec('cannot', { reason: 'no facts' })) }))
    expect(await writeRelease(a.app, a.id)).toMatchObject({ state: 'needs-attention' })
    const b = setup(createFakeDriver({ script: async () => 'I wrote it in my answer instead' }))
    expect(await writeRelease(b.app, b.id)).toMatchObject({ state: 'retry', attempts: 1 })
  })

  it('a GitHub outage while gathering is free too', async () => {
    const app = testApp({ ...github, fileAt: async () => { throw Object.assign(new Error('502'), { infra: true }) } })
    recordCommits(app.db, 'yundera', [{ sha: 'c1', parent: 'p1', message: '', author: '', committed_at: null, files: [] }], 'poll')
    const id = Number(app.db.prepare("INSERT INTO releases (origin, app, version, tag, commit_sha, kind, state, created_at, updated_at) VALUES ('yundera', 'Demo', '1.1.0', 'demo-v1.1.0', 'c1', 'bump', 'pending', '', '')").run().lastInsertRowid)
    expect(await writeRelease(app, id)).toMatchObject({ state: 'retry', attempts: 0 })
  })
})

describe('session tools (invariant 6)', () => {
  it('offers only reads plus finish/cannot: nothing that writes or fetches a URL', () => {
    const names = toolSpecs().map((t) => t.name).sort()
    expect(names).toEqual(['cannot', 'finish', 'get_facts', 'get_previous_note', 'get_upstream_release', 'list_upstream_releases', 'read_store_file'])
    for (const t of WORKSPACE_TOOLS) expect(t.schema.toString()).not.toMatch(/url/i)
  })

  it('serves a session over HTTP with its token only, scoped to its app and sources', async () => {
    const seen: string[] = []
    const { app, id } = setup(
      createFakeDriver({
        script: async (req) => {
          const f = Fastify()
          registerWs(f, app)
          const call = (tool: string, body: unknown, token = req.callback.token) => f.inject({ method: 'POST', url: `/api/v1/ws/${tool}`, headers: { 'x-session-token': token }, payload: body as object })
          seen.push(String((await call('get_facts', {}, 'wrong')).statusCode))
          seen.push((await call('read_store_file', { path: '../Other/docker-compose.yml' })).body)
          seen.push((await call('list_upstream_releases', { repo: 'evil/repo' })).body)
          seen.push((await call('list_upstream_releases', { repo: 'o/app' })).body)
          await call('finish', { body: good(await (await call('get_facts', { part: 'components_table' })).body) })
          seen.push((await call('get_facts', {})).body)
        },
      }),
    )
    expect(await writeRelease(app, id)).toMatchObject({ state: 'ready' })
    expect(seen[0]).toBe('401')
    expect(seen[1]).toMatch(/inside the app folder/)
    expect(seen[2]).toMatch(/not a source of this release/)
    expect(seen[3]).toMatch(/v1\.1\.0/)
    expect(seen[4]).toMatch(/session has ended|unknown or expired/)
  })
})

it('InferenceError kinds stay what the driver said', () => {
  expect(new InferenceError('x', 'timeout').kind).toBe('timeout')
})

describe('replay --write N', () => {
  const addSecond = (app: ReturnType<typeof setup>['app']) =>
    app.db.prepare("INSERT INTO releases (origin, app, version, old_version, tag, commit_sha, kind, state, created_at, updated_at) VALUES ('yundera', 'Demo', '1.1.1', '1.0.0', 'demo-v1.1.1', 'c1', 'bump', 'pending', '', '')").run()

  it('writes the newest N into notes/, and leaves the others alone', async () => {
    const { app, id } = setup()
    addSecond(app)
    const done = await writeNotes(app, 1)
    expect(done.map((r) => [r.tag, r.state])).toEqual([['demo-v1.1.1', 'ready']])
    expect(readFileSync(join(app.dir, 'notes', 'demo-v1.1.1.md'), 'utf8')).toContain('v1.1.1')
    expect(existsSync(join(app.dir, 'notes', 'demo-v1.1.0.md'))).toBe(false)
    expect(getRelease(app.db, id)!.state).toBe('pending')
  })

  it('stops at the first infrastructure failure', async () => {
    const { app, id } = setup(createFakeDriver({ fail: 'missing' }))
    addSecond(app)
    expect((await writeNotes(app, 2)).map((r) => r.state)).toEqual(['retry'])
    expect(getRelease(app.db, id)!.state).toBe('pending')
  })
})
