import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import YAML from 'yaml'
import type { App } from '../context.js'
import { now } from '../db/index.js'
import type { ImageRef } from '../detect/compose.js'
import { GitHubError } from '../github/http.js'
import { githubRepoOf, imageLabels, RegistryError } from './registry.js'

/**
 * Where an image's changes are told (architecture §5.3): `sources.yaml`, then the OCI source
 * label, then heuristics, then none. The answer and how it was reached are facts.
 */

export type SourceVia = 'sources.yaml' | 'oci-label' | 'heuristic' | 'none'

export interface Source {
  image: string
  repo: string | null
  via: SourceVia
  /** A regex with one group that extracts a version from the repo's tags (sources.yaml only). */
  tag_pattern?: string
  detail: string
}

export interface SourceEntry {
  repo: string
  tag_pattern?: string
  note?: string
}

export const SOURCES_TEMPLATE = `# Store Note — where each image's changes are told.
#
# Key: an image repository as the compose writes it, without the tag: \`nextcloud\`,
# \`lscr.io/linuxserver/gimp\`, \`ghcr.io/immich-app/immich-server\`. Value: the GitHub repository
# whose releases describe that image, and optionally a regex with one group that pulls the
# version out of its tags. An entry here wins over the image's OCI label and the heuristics.
#
# nextcloud:
#   repo: nextcloud/server
# lscr.io/linuxserver/gimp:
#   repo: GNOME/gimp
#   tag_pattern: "^GIMP_(\\\\d+)_(\\\\d+)_(\\\\d+)$"
#   note: the linuxserver repo only tells its own packaging changes
{}
`

/** The key an image is known by in sources.yaml: registry-qualified unless on Docker Hub. */
export function imageKey(img: Pick<ImageRef, 'registry' | 'repository'>): string {
  if (img.registry === 'docker.io') return img.repository.replace(/^library\//, '')
  return `${img.registry}/${img.repository}`
}

export class SourcesFile {
  constructor(readonly path: string) {}

  static in(dataDir: string): SourcesFile {
    return new SourcesFile(join(dataDir, 'sources.yaml'))
  }

  text(): string {
    return existsSync(this.path) ? readFileSync(this.path, 'utf8') : SOURCES_TEMPLATE
  }

  /** First boot: the seed shipped in the image, else the empty template. Never overwrites. */
  ensure(seedDir: string): void {
    if (existsSync(this.path)) return
    const seed = join(seedDir, 'sources.yaml')
    writeFileSync(this.path, existsSync(seed) ? readFileSync(seed, 'utf8') : SOURCES_TEMPLATE)
  }

  entries(): Record<string, SourceEntry> {
    const doc = YAML.parse(this.text()) as unknown
    if (!doc || typeof doc !== 'object') return {}
    const out: Record<string, SourceEntry> = {}
    for (const [k, v] of Object.entries(doc as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = { repo: v }
      else if (v && typeof v === 'object' && typeof (v as SourceEntry).repo === 'string') out[k] = v as SourceEntry
    }
    return out
  }

  /** Replace the file; refuses text that does not parse or names a repo not shaped owner/name. */
  save(text: string): void {
    let doc: unknown
    try {
      doc = YAML.parse(text)
    } catch (err) {
      throw new Error(`sources.yaml does not parse: ${(err as Error).message.split('\n')[0]}`)
    }
    if (doc !== null && (typeof doc !== 'object' || Array.isArray(doc))) throw new Error('sources.yaml is a map of image → { repo, tag_pattern? }')
    for (const [k, v] of Object.entries((doc ?? {}) as Record<string, unknown>)) {
      const repo = typeof v === 'string' ? v : (v as SourceEntry | null)?.repo
      if (typeof repo !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error(`${k}: repo must be owner/name`)
      const pat = typeof v === 'object' ? (v as SourceEntry).tag_pattern : undefined
      if (pat !== undefined) {
        try {
          if (new RegExp(pat).source.split('(').length < 2) throw new Error('no group')
        } catch {
          throw new Error(`${k}: tag_pattern must be a regex with one capture group`)
        }
      }
    }
    writeFileSync(this.path, text)
  }
}

const CACHE_DAYS = 7

/** Resolve the source of one image. Infrastructure failures throw (the release retries for free). */
export async function resolveSource(app: App, img: ImageRef, opts: { fresh?: boolean; fetchImpl?: typeof fetch } = {}): Promise<Source> {
  const key = imageKey(img)
  const pinned = SourcesFile.in(app.env.dataDir).entries()[key]
  if (pinned) return { image: key, repo: pinned.repo, via: 'sources.yaml', tag_pattern: pinned.tag_pattern, detail: pinned.note ?? 'pinned in sources.yaml' }

  const cached = app.db.prepare('SELECT * FROM source_cache WHERE image = ?').get(key) as { repo: string | null; via: SourceVia; detail: string; checked_at: string } | undefined
  if (cached && !opts.fresh && Date.now() - Date.parse(cached.checked_at) < CACHE_DAYS * 86400_000) return { image: key, repo: cached.repo, via: cached.via, detail: cached.detail }

  const found = await probe(app, img, opts.fetchImpl)
  app.db
    .prepare('INSERT INTO source_cache (image, repo, via, detail, checked_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(image) DO UPDATE SET repo = excluded.repo, via = excluded.via, detail = excluded.detail, checked_at = excluded.checked_at')
    .run(key, found.repo, found.via, found.detail, now())
  return { image: key, ...found }
}

async function probe(app: App, img: ImageRef, fetchImpl?: typeof fetch): Promise<Omit<Source, 'image'>> {
  const notes: string[] = []
  const ref = img.tag ?? img.digest
  if (ref) {
    try {
      const labels = await imageLabels(img.registry, img.repository, ref, fetchImpl)
      const src = labels?.['org.opencontainers.image.source'] ?? labels?.['org.label-schema.vcs-url']
      const repo = githubRepoOf(src)
      if (repo) return { repo, via: 'oci-label', detail: `org.opencontainers.image.source = ${src}${sameProject(img.repository, repo) ? '' : ' (the label may name a base image, not this one: check, and pin the right one in sources.yaml)'}` }
      notes.push(labels ? (src ? `source label ${src} is not on GitHub` : 'the image has no source label') : 'the image manifest could not be read')
    } catch (err) {
      if (err instanceof RegistryError && err.infra) throw err
      notes.push(`registry: ${(err as Error).message}`)
    }
  }
  const guess = heuristic(img)
  if (guess) {
    try {
      if (await app.github.repoExists(guess)) return { repo: guess, via: 'heuristic', detail: `${notes.join('; ')}; ${guess} exists on GitHub` }
      notes.push(`no GitHub repository ${guess}`)
    } catch (err) {
      if (err instanceof GitHubError && err.infra) throw err
      notes.push((err as Error).message)
    }
  }
  return { repo: null, via: 'none', detail: notes.join('; ') || 'nothing to go on' }
}

/** Whether an image path and a GitHub repo plausibly name the same project (a shared word of 3+ letters). */
export function sameProject(repository: string, repo: string): boolean {
  const words = (x: string) => new Set(x.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !['docker', 'library', 'server', 'app', 'image'].includes(w)))
  const a = words(repository)
  return [...words(repo)].some((w) => a.has(w))
}

/** ghcr.io/<ns>/<repo>(/…) → <ns>/<repo>; a Docker Hub <ns>/<repo> → <ns>/<repo>. */
export function heuristic(img: Pick<ImageRef, 'registry' | 'repository'>): string | null {
  const parts = img.repository.split('/')
  if ((img.registry === 'ghcr.io' || img.registry === 'lscr.io') && parts.length >= 2) {
    if (parts[0] === 'linuxserver') return `linuxserver/docker-${parts[1]}`
    return `${parts[0]}/${parts[1]}`
  }
  if (img.registry === 'docker.io' && parts.length === 2 && parts[0] !== 'library') return `${parts[0]}/${parts[1]}`
  return null
}
