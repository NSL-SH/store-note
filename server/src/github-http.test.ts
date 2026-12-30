import { describe, expect, it } from 'vitest'
import { GitHubClient } from './github/client.js'
import { type GitHubError, ghGet, ghSend, rateState } from './github/http.js'

const REFUSED = "The 'NSL-SH' organization forbids access via a fine-grained personal access tokens if the token's lifetime is greater than 366 days."

/** GitHub refusing the token with `withToken`, and answering `anonymous` to a request without one. */
function github(withToken: () => Response, anonymous: () => Response) {
  const calls: { method: string; authorized: boolean }[] = []
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const authorized = 'authorization' in (init.headers as Record<string, string>)
    calls.push({ method: init.method!, authorized })
    return authorized ? withToken() : anonymous()
  }) as unknown as typeof fetch
  return { calls, http: { token: () => 'a-token', fetchImpl } }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(body), { status, headers })
const failure = (p: Promise<unknown>) => p.then(() => undefined, (e: GitHubError) => e)

describe('a read the token is refused for', () => {
  it('is read again without the token, and leaves the token rate alone', async () => {
    const gh = github(
      json(403, { message: REFUSED }, { 'x-ratelimit-remaining': '4900', 'x-ratelimit-limit': '5000' }),
      json(200, [{ tag_name: 'v1.1.0' }], { 'x-ratelimit-remaining': '1', 'x-ratelimit-limit': '60' }),
    )
    const releases = await new GitHubClient(gh.http).releases('fallback/public')
    expect(releases.map((r) => r.tag_name)).toEqual(['v1.1.0'])
    expect(gh.calls.map((c) => c.authorized)).toEqual([true, false])
    expect(rateState()).toMatchObject({ remaining: 4900, limit: 5000, authenticated: true })
  })

  it('keeps the token error when the anonymous read fails: a private repository is not "not found"', async () => {
    const gh = github(json(403, { message: REFUSED }), json(404, { message: 'Not Found' }))
    const err = await failure(new GitHubClient(gh.http).releaseByTag('fallback/private', 'v1'))
    expect(err).toMatchObject({ status: 403, kind: 'auth', infra: true })
    expect(err!.message).toContain('366 days')
  })

  it('is not retried on a bad token (401) or a rate limit', async () => {
    for (const [status, message, kind] of [[401, 'Bad credentials', 'auth'], [403, 'API rate limit exceeded', 'rate']] as const) {
      const gh = github(json(status, { message }), json(200, {}))
      expect(await failure(ghGet(gh.http, `/repos/fallback/${status}`))).toMatchObject({ kind })
      expect(gh.calls).toHaveLength(1)
    }
  })

  it('is not retried when the question is about the token', async () => {
    const gh = github(json(403, { message: REFUSED }), json(200, {}))
    expect(await failure(new GitHubClient(gh.http).canPush('fallback/push'))).toMatchObject({ kind: 'auth' })
    expect(gh.calls).toHaveLength(1)
  })
})

it('a refused write is never sent again without the token', async () => {
  const gh = github(json(403, { message: REFUSED }), json(201, {}))
  expect(await failure(ghSend(gh.http, 'POST', '/repos/fallback/w/releases', {}))).toMatchObject({ kind: 'auth' })
  expect(gh.calls).toEqual([{ method: 'POST', authorized: true }])
})
