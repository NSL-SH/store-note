import { createHmac } from 'node:crypto'

/**
 * Ghost's Admin API, the part the weekly article needs (architecture §5.9): read the site, look a
 * post up by slug, create a post. The key is a custom integration's `id:secret`; it signs a
 * five-minute token and never leaves this file: not in an error, a log or an answer.
 */

export class GhostError extends Error {
  constructor(message: string, readonly status: number | null) {
    super(message)
  }
}

export interface GhostPost {
  id: string
  slug: string
  url: string
  status: string
  html?: string | null
  tags?: { name: string }[]
}

export interface NewPost {
  title: string
  slug: string
  html: string
  custom_excerpt: string
  status: 'draft' | 'published'
  tags: string[]
}

export const KEY_SHAPE = /^[0-9a-f]{24}:[0-9a-f]{64}$/i

type Answer = { errors?: { message?: string; context?: string }[] }

/** null when it is not JSON: a proxy's page. */
function parse(text: string): Answer | null {
  try {
    return JSON.parse(text) as Answer
  } catch {
    return null
  }
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')

export function ghostToken(key: string, at = Date.now()): string {
  const [id, secret] = key.split(':') as [string, string]
  const iat = Math.floor(at / 1000)
  const unsigned = `${b64({ alg: 'HS256', typ: 'JWT', kid: id })}.${b64({ iat, exp: iat + 300, aud: '/admin/' })}`
  return `${unsigned}.${createHmac('sha256', Buffer.from(secret, 'hex')).update(unsigned).digest('base64url')}`
}

export class GhostClient {
  constructor(private readonly url: string, private readonly key: string, private readonly fetchImpl: typeof fetch = fetch) {
    if (!KEY_SHAPE.test(key)) throw new GhostError('the Ghost key is not an Admin API key (id:secret)', null)
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let res: Response
    let text: string
    try {
      res = await this.fetchImpl(`${this.url.replace(/\/+$/, '')}/ghost/api/admin${path}`, {
        method,
        // A redirect would carry the token elsewhere, and turns a POST into a GET: say it instead.
        redirect: 'manual',
        headers: { Authorization: `Ghost ${ghostToken(this.key)}`, 'Accept-Version': 'v6.0', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
      })
      text = await res.text()
    } catch (err) {
      throw new GhostError(`Ghost did not answer (${(err as Error).name})`, null)
    }
    if (res.status >= 300 && res.status < 400) throw new GhostError("Ghost answered with a redirect: use the site's own public address", res.status)
    const json = parse(text)
    if (!res.ok || !json) {
      const e = json?.errors?.[0]
      throw new GhostError(`Ghost answered ${res.status}${e?.message ? `: ${[e.message, e.context].filter(Boolean).join(' ').slice(0, 300)}` : ''}`, res.status)
    }
    return json as T
  }

  /** Who the key is, by a call that needs it (`/site/` answers anybody). */
  async check(): Promise<{ title: string }> {
    await this.call('GET', '/posts/?limit=1&fields=id')
    return (await this.call<{ site: { title: string } }>('GET', '/site/')).site
  }

  async postBySlug(slug: string): Promise<GhostPost | null> {
    try {
      return (await this.call<{ posts: GhostPost[] }>('GET', `/posts/slug/${encodeURIComponent(slug)}/?include=tags`)).posts[0] ?? null
    } catch (err) {
      if (err instanceof GhostError && err.status === 404) return null
      throw err
    }
  }

  /** The published posts carrying an internal tag, since a date, with their text. */
  async livePosts(tagSlug: string, since: Date): Promise<GhostPost[]> {
    const filter = `tag:${tagSlug}+status:published+published_at:>'${since.toISOString().slice(0, 19).replace('T', ' ')}'`
    return (await this.call<{ posts: GhostPost[] }>('GET', `/posts/?filter=${encodeURIComponent(filter)}&formats=html&limit=50`)).posts
  }

  /** A post on the site. Without a `newsletter` parameter Ghost sends no email, whatever its settings. */
  async createPost(p: NewPost): Promise<GhostPost> {
    const { tags, ...post } = p
    const r = await this.call<{ posts: GhostPost[] }>('POST', '/posts/?source=html', { posts: [{ ...post, tags: tags.map((name) => ({ name })) }] })
    return r.posts[0]!
  }
}
