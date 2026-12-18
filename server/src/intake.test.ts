import { describe, expect, it, vi } from 'vitest'
import { detectCommit } from './detect/index.js'
import type { GhCommit, GhCompare } from './github/client.js'
import { GitHubError } from './github/http.js'
import { pollOrigin } from './intake/poll.js'
import { recordCommits, pendingCommits } from './intake/record.js'
import { getOrigin } from './origins/index.js'
import { Pipeline } from './pipeline/index.js'
import { compose, testApp } from './testing.js'

const gh = (sha: string, parent: string, files?: string[]): GhCommit => ({
  sha,
  commit: { message: `commit ${sha}`, author: { name: 'W', date: '2026-12-18T10:00:00Z' } },
  parents: [{ sha: parent }],
  ...(files ? { files: files.map((filename) => ({ filename, status: 'modified' })) } : {}),
})

describe('intake', () => {
  it('first poll sets the watermark to the head and records nothing (D8)', async () => {
    const app = testApp({ headSha: async () => 'h0' })
    const r = await pollOrigin(app, getOrigin(app.db, 'yundera')!)
    expect(r.added).toBe(0)
    expect(getOrigin(app.db, 'yundera')!.watermark_sha).toBe('h0')
    expect(pendingCommits(app.db)).toHaveLength(0)
  })

  it('records commits after the watermark in order and moves it', async () => {
    const app = testApp({
      compare: async () => ({ status: 'ahead', ahead_by: 2, behind_by: 0, total_commits: 2, merge_base_commit: { sha: 'h0' }, commits: [gh('a1', 'h0'), gh('a2', 'a1')] }) as GhCompare,
    })
    app.db.prepare("UPDATE origins SET watermark_sha = 'h0'").run()
    await pollOrigin(app, getOrigin(app.db, 'yundera')!)
    expect(pendingCommits(app.db).map((c) => c.sha)).toEqual(['a1', 'a2'])
    expect(getOrigin(app.db, 'yundera')!.watermark_sha).toBe('a2')
  })

  it('a crash between insert and watermark move loses nothing (invariant 10)', () => {
    const app = testApp()
    app.db.prepare("UPDATE origins SET watermark_sha = 'h0'").run()
    const boom = vi.spyOn(app.db, 'prepare')
    const real = boom.getMockImplementation()
    boom.mockImplementation(function (this: unknown, sql: string) {
      if (sql.startsWith('UPDATE origins SET watermark_sha')) throw new Error('disk full')
      return (real ?? Object.getPrototypeOf(app.db).prepare).call(app.db, sql)
    } as never)
    expect(() => recordCommits(app.db, 'yundera', [{ sha: 'a1', parent: 'h0', message: '', author: '', committed_at: null, files: null }], 'poll', 'a1')).toThrow()
    boom.mockRestore()
    expect(pendingCommits(app.db)).toHaveLength(0)
    expect(getOrigin(app.db, 'yundera')!.watermark_sha).toBe('h0')
  })

  it('a webhook and a poll seeing the same commit make one row', () => {
    const app = testApp()
    const c = { sha: 'a1', parent: 'h0', message: '', author: '', committed_at: null, files: ['Apps/A/docker-compose.yml'] }
    expect(recordCommits(app.db, 'yundera', [c], 'hook', 'a1')).toBe(1)
    expect(recordCommits(app.db, 'yundera', [c], 'poll', 'a1')).toBe(0)
  })

  it('a forced push restarts from the merge base and opens an alert', async () => {
    const app = testApp({
      compare: async (_r: string, base: string) =>
        base === 'gone'
          ? ({ status: 'diverged', ahead_by: 1, behind_by: 1, total_commits: 1, merge_base_commit: { sha: 'mb' }, commits: [] } as unknown as GhCompare)
          : ({ status: 'ahead', ahead_by: 1, behind_by: 0, total_commits: 1, merge_base_commit: { sha: 'mb' }, commits: [gh('n1', 'mb')] } as GhCompare),
    })
    app.db.prepare("UPDATE origins SET watermark_sha = 'gone'").run()
    await pollOrigin(app, getOrigin(app.db, 'yundera')!)
    expect(getOrigin(app.db, 'yundera')!.watermark_sha).toBe('n1')
    expect(app.db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE key = 'intake.history-rewritten' AND closed_at IS NULL").get()).toEqual({ n: 1 })
  })
})

describe('detect', () => {
  const files: Record<string, string | null> = {
    'Apps/Immich/docker-compose.yml@c1': compose({ image: 'ghcr.io/immich-app/immich-server:v1.119.0' }),
    'Apps/Immich/docker-compose.yml@p1': compose({ image: 'ghcr.io/immich-app/immich-server:v1.118.2' }),
    'Apps/Old/docker-compose.yml@c1': compose({ image: 'a/old:2.0.0' }),
    'Apps/Old/docker-compose.yml@p1': compose({ image: 'a/old:1.0.0' }),
  }
  const github = {
    commit: async () => gh('c1', 'p1', ['Apps/Immich/docker-compose.yml', 'Apps/Old/docker-compose.yml', 'Apps/Icon/icon.png']),
    fileAt: async (_r: string, path: string, ref: string) => files[`${path}@${ref}`] ?? null,
    tagExists: async (_r: string, tag: string) => tag === 'old-v2.0.0',
  }

  it('makes one release per new version, records the rest with a reason', async () => {
    const app = testApp(github)
    recordCommits(app.db, 'yundera', [{ sha: 'c1', parent: null, message: 'bump', author: 'W', committed_at: null, files: null }], 'poll')
    const r = await detectCommit(app, pendingCommits(app.db)[0]!)
    const by = Object.fromEntries(r.changes.map((c) => [c.app, c]))
    expect(by.Immich!.c.kind).toBe('bump')
    expect(by.Immich!.release_id).not.toBeNull()
    expect(by.Old!.release_id).toBeNull()
    expect(by.Old!.note).toMatch(/already exists/)
    expect(by.Icon!.c.kind).toBe('metadata')
    const rel = app.db.prepare('SELECT tag, state, old_version FROM releases').all()
    expect(rel).toEqual([{ tag: 'immich-v1.119.0', state: 'pending', old_version: '1.118.2' }])
    expect(app.db.prepare("SELECT state FROM commits WHERE sha = 'c1'").get()).toEqual({ state: 'done' })
  })

  it('a GitHub outage leaves the commit waiting, not failed (invariant 5)', async () => {
    const app = testApp({ ...github, fileAt: async () => { throw new GitHubError('GitHub GET: 502', 502, 'server') } })
    recordCommits(app.db, 'yundera', [{ sha: 'c1', parent: 'p1', message: '', author: '', committed_at: null, files: ['Apps/Immich/docker-compose.yml'] }], 'poll')
    const p = new Pipeline(app)
    await p.detectPending()
    expect(app.db.prepare("SELECT state, reason FROM commits WHERE sha = 'c1'").get()).toMatchObject({ state: 'new', reason: expect.stringMatching(/^waiting/) })
  })
})
