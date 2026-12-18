/**
 * Reading an image's OCI labels from its registry (architecture §5.3, source step 2). Anonymous:
 * the registry's 401 names the token realm, and a pull token for a public image needs no
 * credential. Only the image's own registry and the realm it names are fetched.
 */

const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ')

export class RegistryError extends Error {
  constructor(message: string, readonly infra: boolean) {
    super(message)
    this.name = 'RegistryError'
  }
}

/** Where the registry's API lives. lscr.io is a redirect to ghcr.io/linuxserver. */
export function registryHost(registry: string, repository: string): { host: string; repository: string } {
  if (registry === 'docker.io') return { host: 'registry-1.docker.io', repository }
  if (registry === 'lscr.io') return { host: 'ghcr.io', repository }
  return { host: registry, repository }
}

const tokens = new Map<string, { token: string; until: number }>()

async function get(url: string, headers: Record<string, string>, fetchImpl: typeof fetch): Promise<Response> {
  try {
    return await fetchImpl(url, { headers, signal: AbortSignal.timeout(20_000), redirect: 'follow' })
  } catch (err) {
    throw new RegistryError(`${new URL(url).host} unreachable: ${(err as Error).message}`, true)
  }
}

async function token(challenge: string, fetchImpl: typeof fetch): Promise<string | null> {
  const m = /^Bearer\s+(.*)$/i.exec(challenge)
  if (!m) return null
  const params = Object.fromEntries([...m[1]!.matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1]!, x[2]!]))
  if (!params.realm || !/^https:\/\//.test(params.realm)) return null
  const key = `${params.realm} ${params.service ?? ''} ${params.scope ?? ''}`
  const hit = tokens.get(key)
  if (hit && hit.until > Date.now()) return hit.token
  const u = new URL(params.realm)
  if (params.service) u.searchParams.set('service', params.service)
  if (params.scope) u.searchParams.set('scope', params.scope)
  const r = await get(u.toString(), {}, fetchImpl)
  if (!r.ok) return null
  const j = (await r.json()) as { token?: string; access_token?: string; expires_in?: number }
  const t = j.token ?? j.access_token
  if (!t) return null
  tokens.set(key, { token: t, until: Date.now() + Math.min((j.expires_in ?? 300) - 30, 3600) * 1000 })
  return t
}

/** The last challenge each repository answered with: later reads send its token up front. */
const challenges = new Map<string, string>()

async function authed(url: string, accept: string, fetchImpl: typeof fetch): Promise<Response> {
  const scope = url.replace(/\/(manifests|blobs)\/.*$/, '')
  const known = challenges.get(scope)
  const pre = known ? await token(known, fetchImpl) : null
  let r = await get(url, pre ? { accept, authorization: `Bearer ${pre}` } : { accept }, fetchImpl)
  if (r.status === 401) {
    const challenge = r.headers.get('www-authenticate') ?? ''
    const t = await token(challenge, fetchImpl)
    if (t) {
      challenges.set(scope, challenge)
      r = await get(url, { accept, authorization: `Bearer ${t}` }, fetchImpl)
    }
  }
  if (r.status === 429) throw new RegistryError(`${new URL(url).host}: rate limited (429)`, true)
  return r
}

/** The image config's labels, or null when the image or its labels cannot be read. */
export async function imageLabels(registry: string, repository: string, reference: string, fetchImpl: typeof fetch = fetch): Promise<Record<string, string> | null> {
  const { host, repository: repo } = registryHost(registry, repository)
  const base = `https://${host}/v2/${repo}`
  let r = await authed(`${base}/manifests/${reference}`, ACCEPT, fetchImpl)
  if (r.status === 404 || r.status === 401 || r.status === 403) return null
  if (r.status >= 500 || r.status === 429) throw new RegistryError(`${host}: ${r.status} on the manifest of ${repo}:${reference}`, true)
  if (!r.ok) return null
  let m = (await r.json()) as { manifests?: { digest: string; platform?: { os?: string; architecture?: string } }[]; config?: { digest: string } }
  if (m.manifests) {
    const pick = m.manifests.find((x) => x.platform?.os === 'linux' && x.platform.architecture === 'amd64') ?? m.manifests.find((x) => x.platform?.os !== 'unknown') ?? m.manifests[0]
    if (!pick) return null
    r = await authed(`${base}/manifests/${pick.digest}`, ACCEPT, fetchImpl)
    if (!r.ok) return null
    m = (await r.json()) as typeof m
  }
  if (!m.config?.digest) return null
  r = await authed(`${base}/blobs/${m.config.digest}`, 'application/json', fetchImpl)
  if (r.status >= 500) throw new RegistryError(`${host}: ${r.status} on the config of ${repo}:${reference}`, true)
  if (!r.ok) return null
  const cfg = (await r.json()) as { config?: { Labels?: Record<string, string> | null } }
  return cfg.config?.Labels ?? {}
}

/** `https://github.com/owner/repo(.git)(/…)` → `owner/repo`; anything else → null. */
export function githubRepoOf(url: string | undefined | null): string | null {
  if (!url) return null
  const m = /^(?:git\+)?(?:https?:\/\/|git@)github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[/#?].*)?$/.exec(url.trim())
  return m ? `${m[1]}/${m[2]}` : null
}
