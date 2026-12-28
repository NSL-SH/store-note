import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { markerOf } from './github/releases.js'
import { publishAllReady, publishNow, publishStage, setArmed, unpublish } from './publish/index.js'
import { getRelease } from './releases/index.js'
import { edit } from './releases/actions.js'
import { testApp } from './testing.js'

/** A store repository on a fake api.github.com: releases and tags, as the REST API answers. */
function fakeGitHub(opts: { status?: number; oddly422?: boolean } = {}) {
  const releases = new Map<number, { id: number; tag_name: string; name: string; body: string; html_url: string; published_at: string }>()
  const tags = new Set<string>()
  const calls: string[] = []
  let next = 100
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${url.pathname}`)
    if (opts.status) return json({ message: 'Bad credentials' }, opts.status)
    const body = init?.body ? JSON.parse(String(init.body)) : null
    let m: RegExpExecArray | null
    if (method === 'POST' && /\/repos\/Yundera\/AppStore\/releases$/.test(url.pathname)) {
      const taken = tags.has(body.tag_name)
      // Like GitHub, two creates in flight together both pass the uniqueness check.
      await new Promise((r) => setTimeout(r, 5))
      if (taken && opts.oddly422) return json({ message: 'Validation Failed', errors: [{ resource: 'Release', code: 'custom', message: 'Published releases must have a valid tag' }] }, 422)
      if (taken) return json({ message: 'Validation Failed', errors: [{ resource: 'Release', code: 'already_exists', field: 'tag_name' }] }, 422)
      const r = { id: next++, tag_name: body.tag_name, name: body.name, body: body.body, html_url: `https://github.com/Yundera/AppStore/releases/tag/${body.tag_name}`, published_at: '2026-12-18T00:00:00Z' }
      releases.set(r.id, r)
      tags.add(r.tag_name)
      return json(r, 201)
    }
    if ((m = /\/releases\/tags\/(.+)$/.exec(url.pathname))) {
      const r = [...releases.values()].find((x) => x.tag_name === decodeURIComponent(m![1]!))
      return r ? json(r) : json({ message: 'Not Found' }, 404)
    }
    if ((m = /\/releases\/(\d+)$/.exec(url.pathname))) {
      const r = releases.get(Number(m[1]))
      if (!r) return json({ message: 'Not Found' }, 404)
      if (method === 'GET') return json(r)
      if (method === 'PATCH') {
        Object.assign(r, body)
        return json(r)
      }
      if (method === 'DELETE') {
        releases.delete(r.id)
        return new Response(null, { status: 204 })
      }
    }
    if (method === 'DELETE' && (m = /\/git\/refs\/tags\/(.+)$/.exec(url.pathname))) {
      return tags.delete(decodeURIComponent(m[1]!)) ? new Response(null, { status: 204 }) : json({ message: 'Reference does not exist' }, 422)
    }
    return json({ message: `unexpected ${method} ${url.pathname}` }, 500)
  }
  return { releases, tags, calls, impl }
}

function setup(gh = fakeGitHub()) {
  vi.stubGlobal('fetch', gh.impl)
  const app = testApp()
  app.secrets.setGithubToken('ghp_' + 'x'.repeat(36))
  const ready = (tag: string) => {
    const id = Number(
      app.db.prepare("INSERT INTO releases (origin, app, version, tag, commit_sha, kind, state, current_rev, created_at, updated_at) VALUES ('yundera', 'Demo', '1.1.0', ?, 'c1', 'bump', 'ready', 1, '', '')").run(tag).lastInsertRowid,
    )
    app.db.prepare("INSERT INTO revisions (release_id, n, body, by, check_json, created_at) VALUES (?, 1, '## Demo v1.1.0\n\nThe note.', 'writer', '{\"ok\":true,\"problems\":[]}', '')").run(id)
    app.db.prepare("INSERT INTO facts (release_id, sha256, json, created_at) VALUES (?, 'f', ?, '')").run(id, JSON.stringify({ release: { title: 'Demo v1.1.0', version: '1.1.0', kind: 'bump' }, components: [], missing: [] }))
    return id
  }
  return { app, gh, ready }
}

beforeEach(() => vi.unstubAllGlobals())
afterEach(() => vi.unstubAllGlobals())

describe('publishing (§5.6)', () => {
  it('disarmed: nothing goes out by itself', async () => {
    const { app, gh, ready } = setup()
    const id = ready('demo-v1.1.0')
    await publishStage(app)
    expect(gh.calls).toEqual([])
    expect(getRelease(app.db, id)!.state).toBe('ready')
  })

  it('arming holds what was ready before; what becomes ready after is published, with the marker', async () => {
    const { app, gh, ready } = setup()
    const before = ready('demo-v1.0.9')
    expect(setArmed(app, true, 'test')).toEqual({ armed: true, held: 1 })
    const after = ready('demo-v1.1.0')
    await publishStage(app)
    expect(getRelease(app.db, before)!.state).toBe('ready')
    const r = getRelease(app.db, after)!
    expect(r).toMatchObject({ state: 'published', github_id: 100, url: 'https://github.com/Yundera/AppStore/releases/tag/demo-v1.1.0' })
    expect(markerOf(gh.releases.get(100)!.body)).toEqual({ release: after, rev: 1 })
    expect(gh.releases.get(100)!.name).toBe('Demo v1.1.0')
  })

  it('a tag someone else made is already-released, never overwritten; our own lost answer is adopted', async () => {
    const { app, gh, ready } = setup()
    gh.tags.add('demo-v1.1.0')
    const theirs = ready('demo-v1.1.0')
    expect((await publishNow(app, theirs, 'test')).ok).toBe(false)
    expect(getRelease(app.db, theirs)!.state).toBe('already-released')

    const mine = ready('demo-v1.2.0')
    gh.tags.add('demo-v1.2.0')
    gh.releases.set(7, { id: 7, tag_name: 'demo-v1.2.0', name: 'x', body: `note\n\n<!-- store-note release=${mine} rev=1 -->`, html_url: 'https://github.com/x', published_at: '' })
    expect((await publishNow(app, mine, 'test')).ok).toBe(true)
    expect(getRelease(app.db, mine)).toMatchObject({ state: 'published', github_id: 7 })
  })

  it('an edit of a published release updates it; a release edited on GitHub is left alone', async () => {
    const { app, gh, ready } = setup()
    const id = ready('demo-v1.1.0')
    await publishNow(app, id, 'test')
    app.db.prepare("UPDATE revisions SET body = body || '\n\n### Updated Components\n### Migration Notes\n### Links\n' || ? WHERE release_id = ?").run('x'.repeat(200), id)
    const body = (app.db.prepare('SELECT body FROM revisions WHERE release_id = ?').get(id) as { body: string }).body
    expect(edit(app, id, body + '\nmore', 'test').release.state).toBe('ready')
    expect((await publishNow(app, id, 'test')).ok).toBe(true)
    expect(gh.calls.filter((c) => c.startsWith('PATCH'))).toHaveLength(1)
    expect(markerOf(gh.releases.get(100)!.body)).toEqual({ release: id, rev: 2 })

    gh.releases.get(100)!.body = 'rewritten by hand on GitHub'
    edit(app, id, body + '\nagain', 'test')
    expect((await publishNow(app, id, 'test')).ok).toBe(false)
    expect(getRelease(app.db, id)!.state).toBe('needs-attention')
    expect(gh.releases.get(100)!.body).toBe('rewritten by hand on GitHub')
  })

  it('unpublish deletes the release and its tag, and holds it so arming does not send it again', async () => {
    const { app, gh, ready } = setup()
    const id = ready('demo-v1.1.0')
    await publishNow(app, id, 'test')
    await unpublish(app, id, 'test')
    expect(gh.releases.size).toBe(0)
    expect(gh.tags.has('demo-v1.1.0')).toBe(false)
    expect(getRelease(app.db, id)).toMatchObject({ state: 'ready', github_id: null, hold: 1 })
    setArmed(app, true, 'test')
    await publishStage(app)
    expect(getRelease(app.db, id)!.state).toBe('ready')
  })

  it('Publish all while the armed stage runs: one release per tag (0.1.0 made two)', async () => {
    const { app, gh, ready } = setup()
    const ids = ['demo-v1.0.1', 'demo-v1.0.2', 'demo-v1.0.3'].map(ready)
    setArmed(app, true, 'test')
    const all = publishAllReady(app, 'test')
    // Every release's hold is cleared as Publish all reaches it: let the stage in at each moment.
    const stages = [publishStage(app), ...[4, 8, 12].map((ms) => new Promise((r) => setTimeout(r, ms)).then(() => publishStage(app)))]
    app.db.prepare('UPDATE releases SET hold = 0').run()
    stages.push(publishStage(app), publishStage(app))
    expect(await all).toEqual({ published: 3, failed: [] })
    await Promise.all(stages)
    expect(gh.calls.filter((c) => c.startsWith('POST'))).toHaveLength(3)
    expect(gh.releases.size).toBe(3)
    for (const id of ids) expect(getRelease(app.db, id)!.state).toBe('published')
  })

  it('any 422 on a tag that is ours adopts the release', async () => {
    const { app, gh, ready } = setup(fakeGitHub({ oddly422: true }))
    const id = ready('demo-v1.2.0')
    gh.tags.add('demo-v1.2.0')
    gh.releases.set(7, { id: 7, tag_name: 'demo-v1.2.0', name: 'x', body: `note\n\n<!-- store-note release=${id} rev=1 -->`, html_url: 'https://github.com/x', published_at: '' })
    expect((await publishNow(app, id, 'test')).ok).toBe(true)
    expect(getRelease(app.db, id)).toMatchObject({ state: 'published', github_id: 7 })
  })

  it('a note regenerated while GitHub answers is not marked published', async () => {
    const { app, ready } = setup()
    const id = ready('demo-v1.1.0')
    const going = publishNow(app, id, 'test')
    await new Promise((r) => setTimeout(r, 1))
    app.db.prepare("UPDATE releases SET state = 'pending' WHERE id = ?").run(id)
    await going
    expect(getRelease(app.db, id)).toMatchObject({ state: 'pending', github_id: 100 })
  })

  it('a refused token opens an alert and retries later, free', async () => {
    const { app, ready } = setup(fakeGitHub({ status: 401 }))
    const id = ready('demo-v1.1.0')
    const r = await publishNow(app, id, 'test')
    expect(r.ok).toBe(false)
    expect(getRelease(app.db, id)).toMatchObject({ state: 'ready', attempts: 0 })
    expect(getRelease(app.db, id)!.next_try_at).not.toBeNull()
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE key = 'github.token' AND closed_at IS NULL").get()).toEqual({ n: 1 })
  })
})
