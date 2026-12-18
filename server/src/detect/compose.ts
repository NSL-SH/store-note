import semver from 'semver'
import YAML from 'yaml'

/**
 * Reading an app's docker-compose.yml (architecture §5.2): its services' images, its store
 * metadata, and the **app version** a release is about.
 */

export interface ImageRef {
  /** As written in the compose. */
  ref: string
  /** `docker.io`, `ghcr.io`, `lscr.io`, `ipcr-metastar.nsl.sh`, … */
  registry: string
  /** Path inside the registry: `library/nginx`, `immich-app/immich-server`. */
  repository: string
  tag: string | null
  digest: string | null
}

export interface Compose {
  services: Record<string, { image?: string } & Record<string, unknown>>
  xca: Record<string, unknown> | null
  xcasaos: Record<string, unknown> | null
}

export class ComposeError extends Error {}

export function parseCompose(text: string): Compose {
  let doc: unknown
  try {
    // Compose files use YAML anchors and merge keys (`<<: *logging`).
    doc = YAML.parse(text, { merge: true, maxAliasCount: 10_000 })
  } catch (err) {
    throw new ComposeError(`docker-compose.yml does not parse: ${(err as Error).message.split('\n')[0]}`)
  }
  if (!doc || typeof doc !== 'object') throw new ComposeError('docker-compose.yml is empty')
  const d = doc as Record<string, unknown>
  const services = (d.services && typeof d.services === 'object' ? d.services : {}) as Compose['services']
  const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : null)
  return { services, xca: obj(d['x-compose-app']), xcasaos: obj(d['x-casaos']) }
}

/** Docker reference grammar, enough for store composes. Variables (`${X}`) are left as written. */
export function parseImageRef(ref: string): ImageRef {
  let rest = ref.trim()
  let digest: string | null = null
  const at = rest.indexOf('@')
  if (at >= 0) {
    digest = rest.slice(at + 1)
    rest = rest.slice(0, at)
  }
  let tag: string | null = null
  const slash = rest.lastIndexOf('/')
  const colon = rest.lastIndexOf(':')
  if (colon > slash) {
    tag = rest.slice(colon + 1)
    rest = rest.slice(0, colon)
  }
  const parts = rest.split('/')
  let registry = 'docker.io'
  if (parts.length > 1 && (parts[0]!.includes('.') || parts[0]!.includes(':') || parts[0] === 'localhost')) registry = parts.shift()!
  let repository = parts.join('/')
  if (registry === 'docker.io' && !repository.includes('/')) repository = `library/${repository}`
  return { ref, registry, repository, tag, digest }
}

/** A tag as users see it in a release: a leading `v` dropped, nothing else touched. */
export function normalizeVersion(tag: string | null | undefined): string | null {
  if (tag === null || tag === undefined) return null
  const t = String(tag).trim()
  if (!t || t.includes('${')) return null
  return t.replace(/^v(?=\d)/i, '')
}

/** The service the app is: x-compose-app.main → x-casaos.main → the only service → the first route's service. */
export function mainService(c: Compose): string | null {
  const names = Object.keys(c.services)
  const pick = (v: unknown) => (typeof v === 'string' && names.includes(v) ? v : null)
  const fromXca = pick(c.xca?.main)
  if (fromXca) return fromXca
  const fromCasa = pick(c.xcasaos?.main)
  if (fromCasa) return fromCasa
  if (names.length === 1) return names[0]!
  const routes = c.xca?.routes
  if (Array.isArray(routes)) for (const r of routes) {
    const s = pick((r as { service?: unknown })?.service)
    if (s) return s
  }
  return null
}

/**
 * Images that are never the app: a router in front of it (97 store apps route through an nginx
 * of their own), the AppShield gate (210 apps' main service is the gate), its database, its cache.
 * Their tag is not the app's version.
 */
const INFRA = /^(library\/)?(nginx|caddy|traefik|haproxy|envoy|postgres|postgis\/postgis|mariadb|mysql|redis|valkey\/valkey|valkey|mongo|memcached|busybox|alpine)$/

export function isInfraImage(repository: string): boolean {
  return INFRA.test(repository) || /(^|\/)(nginx|caddy|postgres|redis|valkey|mariadb|appshield)$/.test(repository)
}

/**
 * The service whose image tag is the app's version: the main service, unless it is a router;
 * then the service named after the app (x-compose-app.id, the main's name without -router), then
 * the first service that is not infrastructure.
 */
export function versionService(c: Compose): string | null {
  const main = mainService(c)
  const img = (name: string) => (typeof c.services[name]?.image === 'string' ? parseImageRef(c.services[name]!.image as string) : null)
  if (main && img(main) && !isInfraImage(img(main)!.repository)) return main
  const names = Object.keys(c.services)
  const wanted = [c.xca?.id, main?.replace(/-router$/, '')].filter((v): v is string => typeof v === 'string')
  for (const w of wanted) {
    const hit = names.find((n) => n.toLowerCase() === w.toLowerCase())
    if (hit && img(hit) && !isInfraImage(img(hit)!.repository)) return hit
  }
  return names.find((n) => img(n) && !isInfraImage(img(n)!.repository)) ?? main
}

export interface AppVersion {
  version: string | null
  from: 'x-compose-app.version' | 'main-image' | 'none'
  main: string | null
  why?: string
}

/** The version a release is about (architecture §5.2). */
export function appVersion(c: Compose): AppVersion {
  const main = mainService(c)
  const declared = c.xca?.version
  if (declared !== undefined && declared !== null && String(declared).trim()) {
    const v = normalizeVersion(String(declared))
    if (v) return { version: v, from: 'x-compose-app.version', main }
  }
  const svc = versionService(c)
  if (!svc) return { version: null, from: 'none', main, why: 'no x-compose-app.version and no main service to read a version from' }
  const image = c.services[svc]?.image
  if (typeof image !== 'string') return { version: null, from: 'none', main, why: `service ${svc} has no image` }
  const ref = parseImageRef(image)
  const v = normalizeVersion(ref.tag)
  if (!v) return { version: null, from: 'none', main, why: ref.digest ? `main image ${ref.repository} is pinned by digest only` : `main image ${ref.repository} has no version tag` }
  return { version: v, from: 'main-image', main }
}

export interface ServiceImage {
  service: string
  image: ImageRef
}

export function imagesOf(c: Compose): ServiceImage[] {
  return Object.entries(c.services)
    .filter(([, s]) => typeof s?.image === 'string')
    .map(([service, s]) => ({ service, image: parseImageRef(s.image as string) }))
}

/**
 * Compare two app versions. Semver when both read as semver (after coercing a loose
 * `1.2` → `1.2.0`); otherwise numeric segments left to right; `null` when neither works.
 */
export function compareVersions(a: string, b: string): number | null {
  if (a === b) return 0
  const sa = semver.valid(a) ?? semver.valid(semver.coerce(a, { includePrerelease: true })?.version ?? '')
  const sb = semver.valid(b) ?? semver.valid(semver.coerce(b, { includePrerelease: true })?.version ?? '')
  if (sa && sb && sa !== sb) return semver.compare(sa, sb)
  const na = a.match(/\d+/g)?.map(Number)
  const nb = b.match(/\d+/g)?.map(Number)
  if (!na || !nb) return null
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const x = na[i] ?? -1
    const y = nb[i] ?? -1
    if (x !== y) return x < y ? -1 : 1
  }
  return null
}

/** Lowercase directory name: the slug existing tags use (`TelegramMCP` → `telegrammcp`). */
export function slugOf(app: string): string {
  return app.toLowerCase()
}

export function tagOf(app: string, version: string): string {
  return `${slugOf(app)}-v${version}`
}
