import { createHmac } from 'node:crypto'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { openAlerts } from './alerts/index.js'
import { registerWeeklyRoutes } from './api/weekly.js'
import { GhostClient, GhostError, ghostToken } from './ghost/client.js'
import { SETTING, setSetting } from './settings.js'
import { testApp } from './testing.js'
import { bulletsOf, composeArticle, summaryOf, toHtml, type PublishedNote } from './weekly/compose.js'
import { lastSlot, linksTo, listArticles, sendDraft, weeklyStage } from './weekly/index.js'

const KEY = 'a'.repeat(24) + ':' + 'b'.repeat(64)
const NOTE = `## Demo v2.0

**Update from v1.0 to v2.0: faster search, and a new editor.**

### What's new
- **Search:** results appear
  as you type.
- Two
  - nested
- Three
- Four

### Breaking Changes
- Export your data first.

### Links
- [Upstream](https://github.com/x/demo)
`
const note = (o: Partial<PublishedNote> = {}): PublishedNote => ({ id: 1, origin: 'yundera', app: 'Demo', title: 'Demo v2.0', kind: 'bump', url: 'https://github.com/x/r/demo', published_at: '2026-12-23T10:00:00Z', body: NOTE, ...o })

/** A Ghost with the parts the client uses. */
function fakeGhost(o: { status?: number; loseAnswer?: boolean } = {}) {
  const posts = new Map<string, Record<string, any>>()
  const calls: { method: string; url: URL; body: any; auth: string }[] = []
  const opts = { ...o }
  const fetchImpl = (async (input: string, init: RequestInit) => {
    const url = new URL(input)
    const body = init.body ? JSON.parse(init.body as string) : null
    calls.push({ method: init.method!, url, body, auth: (init.headers as Record<string, string>).Authorization! })
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
    if (opts.status) return json({ errors: [{ message: 'Invalid token' }] }, opts.status)
    const slug = /\/posts\/slug\/([^/]+)\//.exec(url.pathname)?.[1]
    if (slug) return posts.has(slug) ? json({ posts: [posts.get(slug)] }) : json({ errors: [{ message: 'Resource not found' }] }, 404)
    if (init.method === 'POST') {
      const p = { ...body.posts[0], id: `g${posts.size + 1}`, url: `https://blog.test/${body.posts[0].slug}/` }
      posts.set(p.slug, p)
      if (opts.loseAnswer) {
        opts.loseAnswer = false
        throw new Error('socket hang up')
      }
      return json({ posts: [p] }, 201)
    }
    if (url.searchParams.get('filter')?.includes('tag:hash-store-note+status:published')) return json({ posts: [...posts.values()].filter((p) => p.status === 'published') })
    return json({ posts: [], site: { title: 'Blog' } })
  }) as unknown as typeof fetch
  return { posts, calls, opts, fetchImpl }
}

const MON = new Date(2026, 11, 28, 9, 0, 0)
const at = (h: number, d = 28) => new Date(2026, 11, d, h, 5, 0)

function setup(g = fakeGhost(), mode: 'draft' | 'publish' = 'publish') {
  const app = testApp()
  app.ghostFetch = g.fetchImpl
  app.secrets.setGhostKey(KEY)
  app.config.update(['weekly'], { enabled: true, url: 'https://blog.test', mode })
  setSetting(app.db, SETTING.weeklyFrom, new Date(2026, 11, 22).toISOString())
  let n = 0
  const published = (name: string, when: Date, state = 'published') => {
    n++
    app.db.prepare("INSERT INTO releases (origin, app, version, tag, commit_sha, kind, state, url, published_at, current_rev, created_at, updated_at) VALUES ('yundera', ?, '2.0', ?, 'c', 'bump', ?, ?, ?, 1, '', '')").run(name, `${name}-v${n}`, state, `https://github.com/x/${name}`, when.toISOString().replace(/\.\d+Z$/, 'Z'))
    app.db.prepare("INSERT INTO revisions (release_id, n, body, by, created_at) VALUES (?, 1, ?, 'write', '')").run(n, NOTE)
  }
  return { app, g, published }
}

describe('the article text', () => {
  it('reads the summary and the bullets of a note', () => {
    expect(summaryOf(NOTE)).toBe('Faster search, and a new editor.')
    expect(summaryOf('**Initial AppStore release: a photo library.**')).toBe('A photo library.')
    expect(summaryOf('**Update from v13.0.30 to v13.0.32: fixes.**')).toBe('Fixes.')
    expect(summaryOf('**Initial AppStore release: slskd, a web client.**', 'slskd (Soulseek) v1')).toBe('slskd, a web client.')
    expect(bulletsOf(NOTE, "What's new")).toEqual(['**Search:** results appear as you type.', 'Two', 'Three', 'Four'])
  })
  it('groups new apps and updates, one entry per app with its earlier versions linked', () => {
    const a = composeArticle([note({ id: 1, title: 'Demo v1.9', url: 'https://github.com/x/old', published_at: '2026-12-22T10:00:00Z' }), note({ id: 2 }), note({ id: 3, app: 'Zed', title: 'Zed v1', kind: 'new' })], new Date(2026, 11, 21), new Date(2026, 11, 28))
    expect(a.title).toBe('App store updates: 21–28 December 2026')
    expect(composeArticle([note()], new Date(2026, 11, 28), new Date(2027, 0, 4)).title).toBe('App store updates: 28 December 2026 – 4 January 2027')
    expect(a.markdown).toContain('This week in the app store: 1 new app and 1 updated app.')
    expect(a.markdown.indexOf('### Zed v1')).toBeLessThan(a.markdown.indexOf('### Demo v2.0'))
    expect(a.markdown).toContain('Also this week: [Demo v1.9](https://github.com/x/old).')
    expect(a.markdown).toContain('**Before you update:**\n\n- Export your data first.')
    expect(a.markdown).not.toContain('Four')
    expect(a.excerpt).toBe('1 new app and 1 updated app: Zed, Demo.')
  })
  it('keeps the excerpt within the 300 characters Ghost takes', () => {
    const a = composeArticle(Array.from({ length: 40 }, (_, i) => note({ id: i, app: `Application${i}`, title: `Application ${i} v1` })), MON, MON)
    expect(a.excerpt.length).toBeLessThanOrEqual(300)
    expect(a.excerpt).toMatch(/and \d+ more\.$/)
  })
  it('lets no raw HTML, image or non-https link through', () => {
    const h = toHtml('<script>x</script> [a](javascript:alert(1)) [b](http://x.y) [c](https://x.y) ![i](https://x.y/i.png)')
    expect(h).not.toMatch(/<script|<img|href="(javascript|http:)/)
    expect(h).toContain('<a href="https://x.y">c</a>')
  })
})

describe('the schedule', () => {
  it('finds the latest slot', () => {
    expect(lastSlot(at(10), 1, 9)).toEqual(MON)
    expect(lastSlot(at(8), 1, 9)).toEqual(new Date(2026, 11, 21, 9))
    expect(lastSlot(at(8, 31), 1, 9)).toEqual(MON)
  })
  it('posts the week once, with no newsletter, and only what is published', async () => {
    const { app, g, published } = setup()
    published('Inside', new Date(2026, 11, 24))
    published('TooOld', new Date(2026, 11, 20))
    published('Later', new Date(2026, 11, 28, 9, 30))
    published('Unpublished', new Date(2026, 11, 24), 'ready')
    await weeklyStage(app, at(8))
    expect(g.posts.size).toBe(0)
    await weeklyStage(app, at(10))
    await weeklyStage(app, at(11))
    expect(g.posts.size).toBe(1)
    const post = g.posts.get('app-store-updates-2026-12-28')!
    expect(post.status).toBe('published')
    expect(post.html).toContain('Inside')
    expect(post.html).not.toMatch(/TooOld|Later|Unpublished/)
    expect(post.tags).toEqual([{ name: 'App store updates' }, { name: '#store-note' }])
    expect(g.calls.some((c) => /newsletter|email/.test(c.url.search + Object.keys(c.body?.posts?.[0] ?? {}).join()))).toBe(false)
    expect(listArticles(app)[0]).toMatchObject({ state: 'posted', url: 'https://blog.test/app-store-updates-2026-12-28/' })
    // The next one starts where this one ended.
    await weeklyStage(app, new Date(2027, 0, 4, 9, 5))
    expect(g.posts.get('app-store-updates-2027-01-04')!.html).toContain('Later')
  })
  it('turning it on never posts for a slot already past', async () => {
    const { app, g, published } = setup()
    published('Inside', new Date(2026, 11, 24))
    setSetting(app.db, SETTING.weeklyFrom, at(9).toISOString())
    await weeklyStage(app, at(10))
    expect(g.calls).toHaveLength(0)
    expect(listArticles(app)).toHaveLength(0)
  })
  it('an empty week makes no post', async () => {
    const { app, g } = setup()
    await weeklyStage(app, at(10))
    expect(g.calls).toHaveLength(0)
    expect(listArticles(app)[0]!.state).toBe('empty')
  })
  it('a lost answer is not posted twice', async () => {
    const { app, g, published } = setup(fakeGhost({ loseAnswer: true }))
    published('Inside', new Date(2026, 11, 24))
    await weeklyStage(app, at(10))
    expect(listArticles(app)[0]!.state).toBe('pending')
    expect(openAlerts(app.db).map((a) => a.key)).toEqual(['ghost.post'])
    await weeklyStage(app, new Date(at(10).getTime() + 60_000))
    expect(g.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
    await weeklyStage(app, at(12))
    expect(g.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
    expect(listArticles(app)[0]!.state).toBe('posted')
    expect(openAlerts(app.db)).toEqual([])
  })
  it("leaves somebody else's post at that address alone", async () => {
    const { app, g, published } = setup()
    published('Inside', new Date(2026, 11, 24))
    g.posts.set('app-store-updates-2026-12-28', { id: 'x', slug: 'x', status: 'published', url: '', tags: [{ name: 'news' }] })
    await weeklyStage(app, at(10))
    expect(g.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
    expect(listArticles(app)[0]).toMatchObject({ state: 'pending', reason: expect.stringContaining('not ours') })
  })
  it('does not repeat the notes of a trial somebody published', async () => {
    const { app, g, published } = setup()
    published('Told', new Date(2026, 11, 23))
    published('Fresh', new Date(2026, 11, 26))
    g.posts.set('renamed', { id: 't', slug: 'renamed', status: 'published', html: '<a href="https://github.com/x/Told">note</a>', tags: [{ name: '#store-note' }] })
    await weeklyStage(app, at(10))
    const post = g.posts.get('app-store-updates-2026-12-28')!
    expect(post.html).toContain('Fresh')
    expect(post.html).not.toContain('Told')
    expect(post.custom_excerpt).toBe('1 updated app: Fresh.')
    expect(JSON.parse(listArticles(app)[0]!.release_ids)).toEqual([2])
  })
  it('makes no post when a published trial told everything; a trial left as a draft changes nothing', async () => {
    const run = async (status: string) => {
      const { app, g, published } = setup()
      published('Told', new Date(2026, 11, 23))
      g.posts.set('trial', { id: 't', slug: 'trial', status, html: '<a href="https://github.com/x/Told?ref=blog">note</a>', tags: [{ name: '#store-note' }] })
      await weeklyStage(app, at(10))
      return [listArticles(app)[0]!.state, g.posts.has('app-store-updates-2026-12-28'), openAlerts(app.db).length]
    }
    expect(await run('published')).toEqual(['empty', false, 0])
    expect(await run('draft')).toEqual(['posted', true, 0])
  })
  it('tells a version from a longer one', () => {
    expect(linksTo('<a href="https://x/a-v1.2.1">', 'https://x/a-v1.2')).toBe(false)
    expect(linksTo('<a href="https://x/a-v1.2.1"> <a href="https://x/a-v1.2">', 'https://x/a-v1.2')).toBe(true)
  })
  it('draft mode leaves a draft, and a trial draft moves nothing', async () => {
    const { app, g, published } = setup(fakeGhost(), 'draft')
    published('Inside', new Date(2026, 11, 24))
    await weeklyStage(app, at(10))
    expect(g.posts.get('app-store-updates-2026-12-28')!.status).toBe('draft')
    expect(listArticles(app)[0]).toMatchObject({ state: 'draft', url: 'https://blog.test/ghost/#/editor/post/g1' })
    published('Now', new Date())
    await sendDraft(app, 'test')
    expect([...g.posts.values()].at(-1)).toMatchObject({ status: 'draft', slug: expect.stringMatching(/-trial$/) })
    expect(listArticles(app)).toHaveLength(1)
  })
})

describe('the Ghost key', () => {
  it('signs a short token as Ghost expects', () => {
    const [h, p, s] = ghostToken(KEY, 1_000_000).split('.') as [string, string, string]
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'HS256', typ: 'JWT', kid: 'a'.repeat(24) })
    expect(JSON.parse(Buffer.from(p, 'base64url').toString())).toEqual({ iat: 1000, exp: 1300, aud: '/admin/' })
    expect(s).toBe(createHmac('sha256', Buffer.from('b'.repeat(64), 'hex')).update(`${h}.${p}`).digest('base64url'))
  })
  it('a refusal or a redirect is an error that carries no key', async () => {
    for (const f of [fakeGhost({ status: 401 }).fetchImpl, (async () => new Response(null, { status: 301 })) as unknown as typeof fetch, (async () => { throw new Error(`Ghost ${KEY}`) }) as unknown as typeof fetch]) {
      const err = await new GhostClient('https://blog.test', KEY, f).check().catch((e: unknown) => e)
      expect(err).toBeInstanceOf(GhostError)
      expect((err as Error).message).not.toContain('b'.repeat(64))
    }
  })
  it('is never returned, is refused in the wrong shape, and does not follow a new address', async () => {
    const { app } = setup()
    const f = Fastify()
    registerWeeklyRoutes(f, app)
    expect((await f.inject('/api/v1/weekly')).body).not.toContain('b'.repeat(64))
    expect((await f.inject({ method: 'PUT', url: '/api/v1/weekly/key', payload: { key: 'c'.repeat(26) } })).statusCode).toBe(400)
    expect(app.secrets.ghostKey()).toBe(KEY)
    expect((await f.inject({ method: 'PUT', url: '/api/v1/weekly', payload: { url: 'https://other.test' } })).json()).toEqual({ key_removed: true })
    expect(app.secrets.ghostKey()).toBeUndefined()
    expect(app.config.current.weekly.enabled).toBe(false)
    const on = await f.inject({ method: 'PUT', url: '/api/v1/weekly', payload: { enabled: true } })
    expect(on.statusCode).toBe(400)
  })
})
