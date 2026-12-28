import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GitHubError, ghGet, scrub } from './github/http.js'

const SRC = new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

function sources(dir = SRC): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) return sources(p)
    return p.endsWith('.ts') && !p.endsWith('.test.ts') && !p.endsWith('testing.ts') ? [p] : []
  })
}

const code = (p: string) =>
  readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
    .join('\n')

const rel = (p: string) => relative(SRC, p).replace(/\\/g, '/')

describe('invariant 1: one module writes to GitHub', () => {
  it('only github/http.ts names the GitHub API host', () => {
    const offenders = sources().filter((p) => rel(p) !== 'github/http.ts' && /api\.github\.com/.test(code(p)))
    expect(offenders.map(rel)).toEqual([])
  })
  it('only github/releases.ts uses ghSend', () => {
    const offenders = sources().filter((p) => !['github/http.ts', 'github/releases.ts'].includes(rel(p)) && /\bghSend\b/.test(code(p)))
    expect(offenders.map(rel)).toEqual([])
  })
  it('github/client.ts only reads', () => {
    expect(code(join(SRC, 'github/client.ts'))).not.toMatch(/ghSend|'(POST|PATCH|PUT|DELETE)'/)
  })
})

describe('invariant 1: the token never leaks', () => {
  const token = 'ghp_' + 'a'.repeat(36)
  it('scrub removes the token and anything shaped like one', () => {
    expect(scrub(`bad ${token} and github_pat_${'b'.repeat(30)}`, token)).toBe('bad *** and ***')
  })
  it('an error from GitHub carries no token', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ message: `Bad credentials for ${token}` }), { status: 401 })) as typeof fetch
    const err = await ghGet({ token: () => token, fetchImpl }, '/user').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GitHubError)
    expect((err as Error).message).not.toContain(token)
    expect((err as GitHubError).kind).toBe('auth')
  })
  it('a network failure carries no token', async () => {
    const fetchImpl = (async () => {
      throw new Error(`connect failed with Authorization: Bearer ${token}`)
    }) as typeof fetch
    const err = await ghGet({ token: () => token, fetchImpl }, '/user').catch((e: unknown) => e)
    expect((err as Error).message).not.toContain(token)
    expect((err as GitHubError).kind).toBe('network')
  })
})

describe('invariant 11: arming, the token and deletion belong to a person', () => {
  const PERSON_ONLY = /publish\/index\.js|weekly\/index\.js|ghost\/client\.js|github\/releases\.js|\b(setArmed|publishNow|publishOne|publishAllReady|unpublish|setGithubToken|githubToken|ghostKey|setGhostKey|webhookSecret|rotateWebhookSecret)\s*\(/
  it('the admin tools (chat and MCP) reach none of them', () => {
    for (const f of ['tools/admin.ts', 'chat/index.ts', 'mcp/index.ts']) expect(code(join(SRC, f)), f).not.toMatch(PERSON_ONLY)
  })
  it('the session tools reach none of them either', () => {
    expect(code(join(SRC, 'tools/workspace.ts'))).not.toMatch(PERSON_ONLY)
  })
})
