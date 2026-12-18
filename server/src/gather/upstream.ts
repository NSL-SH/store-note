import { compareVersions } from '../detect/compose.js'
import type { GitHubClient } from '../github/client.js'

/** The version a tag names: through the source's tag_pattern when it has one, else from its first digit. */
export function tagVersion(tag: string, pattern?: string): string | null {
  if (pattern) {
    const m = new RegExp(pattern).exec(tag)
    return m ? m.slice(1).filter((g) => g !== undefined).join('.') : null
  }
  return imageTagVersion(tag.replace(/^[^\d]*/, '')) || null
}

/** Whether `v` lies in (old, new]; with no old, whether it is `new`. */
export function inRange(v: string, oldV: string | null, newV: string): boolean {
  const toNew = v === newV ? 0 : compareVersions(v, newV)
  if (toNew === null || toNew > 0) return false
  if (oldV === null) return toNew === 0
  const toOld = v === oldV ? 0 : compareVersions(v, oldV)
  return toOld !== null && toOld > 0
}

/**
 * An image tag's version, for comparing with the source's tags: its numeric core, keeping a real
 * pre-release (`-rc.1`, `-beta2`) and dropping a variant (`-alpine`, `-worker-mails`,
 * `-self-hosted`, `-ls56`), which semver would otherwise read as a pre-release of the core.
 * Linuxserver tags still match their docker-* repo literally (see `matches`).
 */
export function imageTagVersion(tag: string | null): string | null {
  if (!tag) return null
  const m = /^v?(\d+(?:\.\d+)*)(-(?:rc|beta|alpha|pre)[.\d]*)?/i.exec(tag)
  return m ? m[1]! + (m[2] ?? '') : tag.replace(/^v(?=\d)/i, '')
}

export interface UpstreamRelease {
  tag: string
  name: string | null
  url: string
  published_at: string | null
  body: string
  truncated: boolean
}

export interface Upstream {
  repo: string
  from: string | null
  to: string
  releases: UpstreamRelease[]
  /** When no release matched: the tags in range, and a compare link when both ends are tags. */
  tags?: string[]
  compare_url?: string
  note?: string
}

function matches(tag: string, version: string | null, rawTag: string | null, pattern?: string): boolean {
  if (rawTag && tag === rawTag) return true
  const v = tagVersion(tag, pattern)
  return !!(v && version && v === version)
}

/**
 * The source repository's releases whose tag lies in (old, new], newest first, bodies cut to
 * `budget` characters in all. Image tags and source tags are compared both literally (linuxserver
 * repos tag exactly as the image) and as versions.
 */
export async function upstreamInRange(gh: GitHubClient, repo: string, oldTag: string | null, newTag: string, budget: number, pattern?: string): Promise<Upstream> {
  const oldV = imageTagVersion(oldTag)
  const newV = imageTagVersion(newTag)!
  const keep = (tag: string) => {
    if (tag === newTag) return true
    if (oldTag && tag === oldTag) return false
    const v = tagVersion(tag, pattern)
    return !!v && inRange(v, oldV, newV)
  }
  const all = (await gh.releases(repo, 200)).filter((r) => !r.draft)
  const picked = all.filter((r) => keep(r.tag_name) && (!r.prerelease || matches(r.tag_name, newV, newTag, pattern)))
  const out: Upstream = { repo, from: oldTag, to: newTag, releases: [] }
  let left = budget
  const per = Math.max(2000, Math.floor(budget / Math.max(1, picked.length)))
  for (const r of picked) {
    const body = (r.body ?? '').trim()
    const cap = Math.min(per, left)
    out.releases.push({ tag: r.tag_name, name: r.name, url: r.html_url, published_at: r.published_at, body: body.slice(0, cap), truncated: body.length > cap })
    left -= Math.min(body.length, cap)
    if (left <= 0) break
  }
  if (picked.length > out.releases.length) out.note = `${picked.length - out.releases.length} older release(s) in range left out for length`
  if (!out.releases.length) {
    const tags = await gh.tags(repo, 100)
    out.tags = tags.filter(keep)
    const a = oldTag ? tags.find((t) => matches(t, oldV, oldTag, pattern)) : undefined
    const b = tags.find((t) => matches(t, newV, newTag, pattern))
    if (a && b) out.compare_url = `https://github.com/${repo}/compare/${encodeURIComponent(a)}...${encodeURIComponent(b)}`
    out.note = all.length ? `no release of ${repo} in range${out.tags.length ? '; tags only' : ''}` : `${repo} publishes no GitHub releases${out.tags.length ? '; tags only' : ''}`
  }
  return out
}
