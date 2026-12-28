import { createHash } from 'node:crypto'
import type { App } from '../context.js'
import { now } from '../db/index.js'
import { appVersion, compareVersions, imagesOf, isInfraImage, parseCompose, slugOf, versionService, type Compose, type ServiceImage } from '../detect/compose.js'
import { getOrigin } from '../origins/index.js'
import type { ReleaseRow } from '../releases/index.js'
import { imageKey, resolveSource, type Source } from './sources.js'
import { imageTagVersion, upstreamInRange, type Upstream } from './upstream.js'

/** What the writer is given about one release (architecture §5.3). Built by code; the model only reads it. */
export interface Facts {
  release: {
    id: number
    store: string
    app: string
    tag: string
    title: string
    version: string
    old_version: string | null
    kind: 'new' | 'bump'
    commit: { sha: string; message: string; url: string }
  }
  app: {
    title: string
    tagline: string | null
    description: string | null
    developer: string | null
    category: string | null
    architectures: string[]
    credentials: { label: string | null; username?: string; note: string | null }[]
    folders: string[]
    routes: string[]
    sso: boolean
    version_from: string
  }
  /** Every service, before (the previous release, or the commit's parent) and after. */
  components: { service: string; image: string; before: string | null; after: string | null; moved: boolean; infra: boolean; own: boolean }[]
  /** Component-only commits since the previous release, carried into this one (D15). */
  carried: { sha: string; message: string }[]
  previous_release: { tag: string; url: string | null; published_at: string | null; body: string | null } | null
  sources: Source[]
  upstream: Upstream[]
  /** The store's own commit messages for the app since its previous release (own images). */
  own_commits: { sha: string; message: string; date: string | null }[]
  missing: string[]
}

/**
 * Which earlier service each current one continues. A service name alone proves nothing: Seafile's
 * `seafile` was a router before it was the app, and its tag showed as the app's earlier version. So:
 * the same service on the same image, then the same image under another service name (a rename),
 * then the same service whose image kept its name but changed registry or owner. Each earlier
 * service is used once; what is left was removed or replaced.
 */
export function matchBefore(after: Compose, before: Compose | null): Map<string, ServiceImage> {
  const left = before ? imagesOf(before) : []
  const out = new Map<string, ServiceImage>()
  const name = (s: ServiceImage) => s.image.repository.split('/').pop()
  const rules: ((a: ServiceImage, b: ServiceImage) => boolean)[] = [
    (a, b) => a.service === b.service && imageKey(a.image) === imageKey(b.image),
    (a, b) => imageKey(a.image) === imageKey(b.image),
    (a, b) => a.service === b.service && name(a) === name(b),
  ]
  for (const same of rules) {
    for (const a of imagesOf(after)) {
      if (out.has(a.service)) continue
      const i = left.findIndex((b) => same(a, b))
      if (i >= 0) out.set(a.service, left.splice(i, 1)[0]!)
    }
  }
  return out
}

/**
 * The images whose upstream matters for a release: the one the version is read from, and every
 * other non-infrastructure image that moved (for a new app: all of them).
 */
export function relevantImages(after: Compose, before: Compose | null, kind: 'new' | 'bump') {
  const vsvc = versionService(after)
  const prev = matchBefore(after, before)
  return imagesOf(after).filter(({ service, image }) => {
    if (isInfraImage(image.repository)) return false
    if (service === vsvc) return true
    return kind === 'new' || prev.get(service)?.image.ref !== image.ref
  })
}

/** Gathering failed on infrastructure: the release retries for free (invariant 5). */
export class GatherDeferred extends Error {}

const loc = (v: unknown): string | null => {
  if (typeof v === 'string') return v.trim() || null
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    const s = o.en_us ?? o.en_US ?? o.en ?? Object.values(o)[0]
    return typeof s === 'string' ? s.trim() || null : null
  }
  return null
}

function storeInfo(c: Compose, versionFrom: string): Facts['app'] {
  const x = { ...(c.xcasaos ?? {}), ...(c.xca ?? {}) } as Record<string, unknown>
  const creds = Array.isArray(c.xca?.credentials) ? (c.xca!.credentials as Record<string, unknown>[]) : []
  const folders = Array.isArray(c.xca?.folders)
    ? (c.xca!.folders as unknown[]).map((f) => (typeof f === 'string' ? f : String((f as { path?: string })?.path ?? ''))).filter(Boolean)
    : Object.values(c.services).flatMap((s) => ((s.volumes as unknown[]) ?? []).map((v) => (typeof v === 'string' ? v.split(':')[0]! : String((v as { source?: string })?.source ?? ''))).filter((p) => p.startsWith('/DATA')))
  const routes = Array.isArray(c.xca?.routes) ? (c.xca!.routes as { name?: string; service?: string }[]).map((r) => r.name ?? r.service ?? '').filter(Boolean) : []
  const tipsBefore = loc((c.xcasaos?.tips as Record<string, unknown> | undefined)?.before_install)
  return {
    title: loc(x.title) ?? 'Untitled',
    tagline: loc(x.tagline),
    description: loc(x.description),
    developer: typeof x.developer === 'string' ? x.developer : typeof x.author === 'string' ? x.author : null,
    category: typeof x.category === 'string' ? x.category : null,
    architectures: Array.isArray(x.architectures) ? (x.architectures as string[]) : [],
    credentials: creds.length
      ? creds.map((k) => ({ label: loc(k.label), ...(typeof k.username === 'string' ? { username: k.username } : {}), note: loc(k.note) }))
      : tipsBefore
        ? [{ label: 'Before install', note: tipsBefore }]
        : [],
    folders: [...new Set(folders)],
    routes,
    sso: !!c.xca?.oidc || Object.values(c.services).some((s) => typeof s.image === 'string' && /appshield/.test(s.image)),
    version_from: versionFrom,
  }
}

const isOwn = (app: App, registry: string, repository: string) => app.config.current.gather.own_registries.some((r) => `${registry}/${repository}`.toLowerCase().startsWith(r.toLowerCase().replace(/\/$/, '') + '/'))

/**
 * Build and store the facts of one release. Throws GatherDeferred when GitHub or a registry is
 * down; a source that is simply not found is a fact (`missing`), never a failure.
 */
export async function gather(app: App, rel: ReleaseRow): Promise<{ facts: Facts; sha256: string; id: number }> {
  const origin = getOrigin(app.db, rel.origin)
  if (!origin) throw new Error(`store ${rel.origin} is not configured`)
  const gh = app.github
  const dir = `${origin.apps_path}/${rel.app}`
  const missing: string[] = []
  try {
    const afterText = await gh.fileAt(origin.repo, `${dir}/docker-compose.yml`, rel.commit_sha)
    if (afterText === null) throw new Error(`${dir}/docker-compose.yml is gone at ${rel.commit_sha.slice(0, 7)}`)
    const after = parseCompose(afterText)
    const commit = await gh.commit(origin.repo, rel.commit_sha)

    // The previous release: our own row for this app, else the highest earlier tag on the store.
    const slug = slugOf(rel.app)
    const tags = (await gh.matchingTags(origin.repo, `${slug}-v`)).filter((t) => t.tag !== rel.tag)
    const earlier = tags
      .map((t) => ({ ...t, v: t.tag.slice(slug.length + 2) }))
      .filter((t) => (compareVersions(t.v, rel.version) ?? -1) < 0)
      .sort((a, b) => compareVersions(b.v, a.v) ?? 0)[0]
    let previous: Facts['previous_release'] = null
    if (earlier) {
      const r = await gh.releaseByTag(origin.repo, earlier.tag)
      previous = { tag: earlier.tag, url: r?.html_url ?? null, published_at: r?.published_at ?? null, body: r?.body ? r.body.slice(0, 6000) : null }
    }

    // "Before": the compose at the previous release's commit when we know it, else at the parent
    // of the oldest carried component commit, else at this commit's parent.
    const carriedRows = app.db
      .prepare(
        `SELECT c.sha, c.message, c.parent, c.id FROM changes x JOIN commits c ON c.id = x.commit_id
         WHERE c.origin = ? AND x.app = ? AND x.kind = 'component' AND c.id < (SELECT id FROM commits WHERE origin = ? AND sha = ?)
           AND c.id > COALESCE((SELECT MAX(c2.id) FROM releases r2 JOIN commits c2 ON c2.origin = r2.origin AND c2.sha = r2.commit_sha
                                WHERE r2.origin = ? AND r2.app = ? AND r2.id <> ? AND r2.state NOT IN ('skipped')), 0)
         ORDER BY c.id`,
      )
      .all(rel.origin, rel.app, rel.origin, rel.commit_sha, rel.origin, rel.app, rel.id) as { sha: string; message: string; parent: string | null }[]
    const beforeRef = earlier?.sha ?? carriedRows[0]?.parent ?? commit.parents[0]?.sha ?? null
    const beforeText = beforeRef ? await gh.fileAt(origin.repo, `${dir}/docker-compose.yml`, beforeRef) : null
    let before: Compose | null = null
    try {
      before = beforeText ? parseCompose(beforeText) : null
    } catch {
      missing.push('the previous compose does not parse; components are listed without their earlier tag')
    }

    const av = appVersion(after)
    const vsvc = versionService(after)
    const matched = matchBefore(after, before)
    const components: Facts['components'] = imagesOf(after).map(({ service, image }) => {
      const b = matched.get(service)?.image
      return {
        service,
        image: imageKey(image),
        before: b ? (b.tag ?? b.digest) : null,
        after: image.tag ?? image.digest,
        moved: (b?.ref ?? null) !== image.ref,
        infra: isInfraImage(image.repository),
        own: isOwn(app, image.registry, image.repository),
      }
    })
    const continued = new Set([...matched.values()].map((s) => s.service))
    for (const { service, image: b } of before ? imagesOf(before) : []) {
      if (!continued.has(service)) components.push({ service, image: imageKey(b), before: b.tag ?? b.digest, after: null, moved: true, infra: isInfraImage(b.repository), own: isOwn(app, b.registry, b.repository) })
    }

    // Sources and upstream changes for the images that matter: the one the version is read
    // from, and every other non-infrastructure image that moved (for a new app: all of them).
    const budget = app.config.current.gather.upstream_chars
    const relevant = relevantImages(after, before, rel.kind)
    const sources: Source[] = []
    const upstream: Upstream[] = []
    // One image used by several services (Appwrite runs one image as eight workers) counts once.
    const ranges = new Map<string, { image: (typeof relevant)[number]['image']; from: string | null; to: string }>()
    for (const { service, image } of relevant) {
      const comp = components.find((c) => c.service === service)!
      if (!image.tag) continue
      const from = rel.kind === 'new' ? null : (comp.before ?? (service === vsvc ? rel.old_version : null))
      ranges.set(`${imageKey(image)} ${from} ${image.tag}`, { image, from, to: image.tag })
    }
    const seenSources = new Set<string>()
    const seenUpstream = new Set<string>()
    for (const { image, from, to } of ranges.values()) {
      const src = await resolveSource(app, image)
      if (!seenSources.has(src.image)) {
        seenSources.add(src.image)
        sources.push(src)
        if (!src.repo) missing.push(`no source repository for ${src.image} (${src.detail}); pin one in sources.yaml`)
      }
      if (!src.repo) continue
      const key = `${src.repo} ${imageTagVersion(from)} ${imageTagVersion(to)}`
      if (seenUpstream.has(key)) continue
      seenUpstream.add(key)
      try {
        const up = await upstreamInRange(gh, src.repo, from, to, Math.floor(budget / Math.max(1, ranges.size)), src.tag_pattern)
        upstream.push(up)
        if (!up.releases.length) missing.push(`${src.repo}: ${up.note}`)
      } catch (err) {
        if ((err as { infra?: boolean }).infra) throw err
        missing.push(`${src.repo}: ${(err as Error).message}`)
      }
    }

    let ownCommits: Facts['own_commits'] = []
    if (components.some((c) => c.own && !c.infra)) {
      const list = await gh.commitsForPath(origin.repo, dir, rel.commit_sha, 30)
      const stop = list.findIndex((c) => c.sha === earlier?.sha)
      ownCommits = (stop >= 0 ? list.slice(0, stop) : list.slice(0, 15)).map((c) => ({ sha: c.sha, message: c.commit.message, date: c.commit.author?.date ?? null }))
    }

    const info = storeInfo(after, av.from === 'x-compose-app.version' ? 'x-compose-app.version' : `the ${vsvc} image tag`)
    const facts: Facts = {
      release: {
        id: rel.id,
        store: origin.repo,
        app: rel.app,
        tag: rel.tag,
        title: `${info.title} v${rel.version}`,
        version: rel.version,
        old_version: rel.old_version,
        kind: rel.kind,
        commit: { sha: rel.commit_sha, message: commit.commit.message, url: `https://github.com/${origin.repo}/commit/${rel.commit_sha}` },
      },
      app: info,
      components,
      carried: carriedRows.map((c) => ({ sha: c.sha, message: c.message })),
      previous_release: previous,
      sources,
      upstream,
      own_commits: ownCommits,
      missing,
    }
    const json = JSON.stringify(facts)
    const sha256 = createHash('sha256').update(json).digest('hex')
    const r = app.db.prepare('INSERT INTO facts (release_id, sha256, json, created_at) VALUES (?, ?, ?, ?)').run(rel.id, sha256, json, now())
    return { facts, sha256, id: Number(r.lastInsertRowid) }
  } catch (err) {
    if ((err as { infra?: boolean }).infra) throw new GatherDeferred((err as Error).message)
    throw err
  }
}

export function latestFacts(app: App, releaseId: number): { facts: Facts; sha256: string; created_at: string } | null {
  const r = app.db.prepare('SELECT sha256, json, created_at FROM facts WHERE release_id = ? ORDER BY id DESC LIMIT 1').get(releaseId) as { sha256: string; json: string; created_at: string } | undefined
  return r ? { facts: JSON.parse(r.json) as Facts, sha256: r.sha256, created_at: r.created_at } : null
}
