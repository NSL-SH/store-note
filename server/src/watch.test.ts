import { beforeEach, describe, expect, it } from 'vitest'
import { openAlert, openAlerts } from './alerts/index.js'
import { GitHubClient } from './github/client.js'
import { GitHubError, forgetTokenExpiry } from './github/http.js'
import { Pipeline } from './pipeline/index.js'
import { recheckToken, watchStage } from './status/watch.js'
import { testApp } from './testing.js'

const HOUR = 3_600_000
const at = new Date('2027-01-10T12:00:00.000Z')
const ago = (h: number) => new Date(at.getTime() - h * HOUR).toISOString()
type A = ReturnType<typeof testApp>
const keys = (app: A) => openAlerts(app.db).map((a) => a.key).sort()

const release = (app: A, state: string, reason: string | null = null, updated = ago(0)) =>
  app.db
    .prepare("INSERT INTO releases (origin, app, version, tag, commit_sha, kind, state, reason, current_rev, created_at, updated_at) VALUES ('yundera', 'Demo', '1.1.0', 'demo-v1.1.0', 'c1', 'bump', ?, ?, 1, ?, ?)")
    .run(state, reason, ago(100), updated).lastInsertRowid as number
const session = (app: A, id: number, outcome: string | null, h: number) =>
  app.db.prepare("INSERT INTO sessions (id, release_id, kind, started_at, outcome) VALUES (?, ?, 'gather', ?, ?)").run(`${outcome}-${h}`, id, ago(h), outcome)
const setState = (app: A, state: string) => app.db.prepare('UPDATE releases SET state = ?').run(state)

beforeEach(() => forgetTokenExpiry())

describe('stuck work (§8.4)', () => {
  it('a release that only fails on infrastructure for 3 hours opens release.stuck, through its tries, until it is written', async () => {
    const app = testApp()
    const id = release(app, 'retry', 'waiting: gathering: 403')
    session(app, id, 'infra', 2)
    await watchStage(app, at)
    expect(keys(app)).toEqual([])
    session(app, id, 'infra', 4)
    await watchStage(app, at)
    expect(keys(app)).toEqual(['release.stuck'])
    setState(app, 'gathering')
    await watchStage(app, at)
    expect(keys(app)).toEqual(['release.stuck'])
    setState(app, 'ready')
    await watchStage(app, at)
    expect(keys(app)).toEqual([])
  })

  it('counts only the failures since the last session that ended', async () => {
    const app = testApp()
    const id = release(app, 'retry')
    session(app, id, 'infra', 50)
    session(app, id, 'finished', 40)
    session(app, id, 'infra', 1)
    await watchStage(app, at)
    expect(keys(app)).toEqual([])
  })

  it('a crashed write opens it too', async () => {
    const app = testApp()
    release(app, 'writing', null, ago(4))
    await watchStage(app, at)
    expect(keys(app)).toEqual(['release.stuck'])
  })

  it('publish.blocked needs publishing armed and failing: held or disarmed waits by choice', async () => {
    const app = testApp()
    app.secrets.setGithubToken('t')
    app.github.canPush = async () => true
    const id = release(app, 'ready', 'publishing failed, will retry: 403')
    app.db.prepare("INSERT INTO revisions (release_id, n, body, by, created_at) VALUES (?, 1, '', 'write', ?)").run(id, ago(4))
    await watchStage(app, at)
    expect(keys(app)).toEqual([])
    app.config.update(['publish'], { armed: true })
    await watchStage(app, at)
    expect(keys(app)).toEqual(['publish.blocked'])
    app.db.prepare('UPDATE releases SET hold = 1').run()
    await watchStage(app, at)
    expect(keys(app)).toEqual([])
  })

  it('a commit that waits too long or failed detection opens detect.blocked', async () => {
    const app = testApp()
    const add = (sha: string, state: string, seen: string, done: string | null) => app.db.prepare("INSERT INTO commits (origin, sha, via, state, seen_at, done_at) VALUES ('yundera', ?, 'poll', ?, ?, ?)").run(sha, state, seen, done)
    add('a', 'new', ago(1), null)
    add('b', 'error', ago(300), ago(299))
    await watchStage(app, at)
    expect(keys(app)).toEqual([])
    add('c', 'error', ago(2), ago(2))
    await watchStage(app, at)
    expect(keys(app)).toEqual(['detect.blocked'])
  })

  it('alerts about an event close when it does not happen again', async () => {
    const app = testApp()
    openAlert(app.db, 'intake.hook-signature', 'x')
    app.db.prepare('UPDATE alerts SET updated_at = ?').run(ago(23))
    await watchStage(app, at)
    expect(keys(app)).toEqual(['intake.hook-signature'])
    app.db.prepare('UPDATE alerts SET updated_at = ?').run(ago(25))
    await watchStage(app, at)
    expect(keys(app)).toEqual([])
  })
})

describe('the token (§8.4)', () => {
  it('github.access opens when GitHub refuses it, stays through an outage, closes when it is taken', async () => {
    const app = testApp()
    app.secrets.setGithubToken('t')
    const answer = async (fn: () => Promise<boolean>) => {
      app.github.canPush = fn
      recheckToken(app)
      await watchStage(app, at)
      return keys(app)
    }
    expect(await answer(async () => { throw new GitHubError('401 Bad credentials', 401, 'auth') })).toEqual(['github.access'])
    expect(await answer(async () => { throw new GitHubError('503', 503, 'server') })).toEqual(['github.access'])
    expect(await answer(async () => true)).toEqual([])
    expect(await answer(async () => false)).toEqual(['github.access'])
  })

  it('without one, only armed publishing needs a person', async () => {
    const app = testApp()
    await watchStage(app, at)
    expect(keys(app)).toEqual([])
    app.config.update(['publish'], { armed: true })
    recheckToken(app)
    await watchStage(app, at)
    expect(keys(app)).toEqual(['github.access'])
  })

  it.each([
    ['2027-01-20 10:00:00 UTC', ['github.token-expiry']],
    ['2027-01-20 10:00:00 +0100', ['github.token-expiry']],
    ['2027-03-20 10:00:00 UTC', []],
  ])('reads the expiry GitHub sends (%s)', async (expires, want) => {
    const app = testApp()
    app.secrets.setGithubToken('t')
    const fetchImpl = (async () => new Response('{"permissions":{"push":true}}', { headers: { 'github-authentication-token-expiration': expires } })) as unknown as typeof fetch
    app.github = new GitHubClient({ token: () => 't', fetchImpl })
    await watchStage(app, at)
    expect(keys(app)).toEqual(want)
    forgetTokenExpiry()
    await watchStage(app, at)
    expect(keys(app)).toEqual([])
  })
})

describe('the pipeline watching itself (§8.4)', () => {
  it('opens pipeline.stalled when no tick ends well, closes it when one does', async () => {
    const app = testApp()
    const p = new Pipeline(app)
    app.config.current.origins.length = 0
    let fail = true
    p.stages.push(async () => {
      if (fail) throw new Error('disk full')
    })
    await p.tick()
    p.watch()
    expect(keys(app)).toEqual([])
    p.watch(Date.now() + 31 * 60_000)
    expect(openAlerts(app.db)[0]).toMatchObject({ key: 'pipeline.stalled', detail: 'disk full' })
    fail = false
    await p.tick()
    p.watch()
    expect(keys(app)).toEqual([])
  })
})
