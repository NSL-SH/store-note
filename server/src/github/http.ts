/**
 * The only place that talks to api.github.com (tested). Two doors:
 *
 * - `ghGet` — reads, with an ETag cache (a 304 costs no rate limit when authenticated). A 403 on the
 *   token is read again without it: an organization can refuse a token for its public repositories too.
 * - `ghSend` — writes. **Only `github/releases.ts` may import it** (invariant 1, tested).
 *
 * The token is read per call, never stored here, and scrubbed from every error message.
 */

export const GITHUB_API = 'https://api.github.com'

export type GitHubFailure = 'auth' | 'rate' | 'server' | 'notfound' | 'client' | 'network'

export class GitHubError extends Error {
  constructor(message: string, readonly status: number, readonly kind: GitHubFailure, readonly body?: unknown) {
    super(message)
    this.name = 'GitHubError'
  }
  /** Infrastructure: retried for free (invariant 5). */
  get infra(): boolean {
    return this.kind === 'auth' || this.kind === 'rate' || this.kind === 'server' || this.kind === 'network'
  }
}

export interface GitHubHttp {
  token(): string | undefined
  fetchImpl?: typeof fetch
}

export interface RateState {
  remaining?: number
  limit?: number
  reset_at?: string
  authenticated: boolean
}

const rate: RateState = { authenticated: false }
const etags = new Map<string, { etag: string; body: unknown }>()
const ETAG_MAX = 2000

/** When the token stops working, as GitHub says it on each answer; unset for one that never expires. */
let expiresAt: string | undefined

export function tokenExpiry(): string | undefined {
  return expiresAt
}

/** The token was replaced: what GitHub said of the old one no longer holds. */
export function forgetTokenExpiry(): void {
  expiresAt = undefined
}

export function rateState(): RateState {
  return { ...rate }
}

export function scrub(text: string, token: string | undefined): string {
  let t = text
  if (token) t = t.split(token).join('***')
  return t.replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '***')
}

function headers(h: GitHubHttp, extra: Record<string, string> = {}): Record<string, string> {
  const token = h.token()
  return {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'store-note',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...extra,
  }
}

function classify(status: number, message: string, res: Response | undefined): GitHubFailure {
  if (status === 401) return 'auth'
  if ((status === 403 || status === 429) && (res?.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(message))) return 'rate'
  if (status === 403) return 'auth'
  if (status === 404) return 'notfound'
  if (status >= 500) return 'server'
  return 'client'
}

function track(res: Response, authenticated: boolean): void {
  const rem = res.headers.get('x-ratelimit-remaining')
  const lim = res.headers.get('x-ratelimit-limit')
  const reset = res.headers.get('x-ratelimit-reset')
  if (rem !== null) rate.remaining = Number(rem)
  if (lim !== null) rate.limit = Number(lim)
  if (reset !== null) rate.reset_at = new Date(Number(reset) * 1000).toISOString()
  rate.authenticated = authenticated
  // `2027-01-31 10:00:00 UTC` (or `+0100`)
  const expires = Date.parse(res.headers.get('github-authentication-token-expiration') ?? '')
  if (authenticated && !Number.isNaN(expires)) expiresAt = new Date(expires).toISOString()
}

async function call(h: GitHubHttp, method: string, path: string, body: unknown, extra: Record<string, string>, cacheKey?: string, anonymous = false): Promise<{ status: number; body: unknown; text: string }> {
  const url = path.startsWith('http') ? path : `${GITHUB_API}${path}`
  if (!url.startsWith(GITHUB_API + '/')) throw new GitHubError(`refusing a non-GitHub URL`, 0, 'client')
  const token = h.token()
  const hit = cacheKey ? etags.get(cacheKey) : undefined
  let res: Response
  try {
    res = await (h.fetchImpl ?? fetch)(url, {
      method,
      headers: headers(h, { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(hit ? { 'if-none-match': hit.etag } : {}), ...extra }),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    })
  } catch (err) {
    throw new GitHubError(scrub(`GitHub unreachable: ${(err as Error).message}`, token), 0, 'network')
  }
  // The anonymous budget is not the token's: the rate the Status page and github.rate watch stays the token's.
  if (!anonymous) track(res, !!token)
  if (res.status === 304 && hit) return { status: 200, body: hit.body, text: '' }
  const text = await res.text()
  let parsed: unknown = text
  try {
    parsed = text ? JSON.parse(text) : undefined
  } catch {
    /* raw content */
  }
  if (!res.ok) {
    const msg = (parsed as { message?: string })?.message ?? text.slice(0, 200)
    throw new GitHubError(scrub(`GitHub ${method} ${path}: ${res.status} ${msg}`, token), res.status, classify(res.status, msg, res), parsed)
  }
  const etag = res.headers.get('etag')
  if (cacheKey && etag) {
    if (etags.size >= ETAG_MAX) etags.delete(etags.keys().next().value!)
    etags.set(cacheKey, { etag, body: parsed })
  }
  return { status: res.status, body: parsed, text }
}

/**
 * A read. `raw` asks for file contents as text (vnd.github.raw). When GitHub answers 403 to the token
 * (not a rate limit), the read is tried once without it; if that fails too, the token's error is the one
 * thrown, so a private repository is still `auth` and never `notfound`. A 401 is not retried: the token
 * itself is bad, and that must show. `tokenOnly` is for questions about the token.
 */
export async function ghGet<T>(h: GitHubHttp, path: string, opts: { raw?: boolean; tokenOnly?: boolean } = {}): Promise<T> {
  const accept: Record<string, string> = opts.raw ? { accept: 'application/vnd.github.raw+json' } : {}
  const cacheKey = `${opts.raw ? 'raw:' : ''}${path}`
  const r = await call(h, 'GET', path, undefined, accept, cacheKey).catch(async (err: unknown) => {
    const refused = err instanceof GitHubError && err.status === 403 && err.kind === 'auth'
    if (!refused || opts.tokenOnly || !h.token()) throw err
    return call({ ...h, token: () => undefined }, 'GET', path, undefined, accept, cacheKey, true).catch(() => {
      throw err
    })
  })
  return (opts.raw ? (typeof r.body === 'string' ? r.body : r.text) : r.body) as T
}

/** A write. Only github/releases.ts may import this (invariant 1). */
export async function ghSend<T>(h: GitHubHttp, method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const r = await call(h, method, path, body, {})
  return r.body as T
}
