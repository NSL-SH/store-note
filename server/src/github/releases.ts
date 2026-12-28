import type { App } from '../context.js'
import type { ReleaseRow } from '../releases/index.js'
import { GitHubError, ghGet, ghSend, type GitHubHttp } from './http.js'

/**
 * The only module that writes to GitHub (invariant 1, tested): it creates, updates and deletes
 * releases on a store, and deletes the tag a release made. Every body it writes carries the marker;
 * it updates or deletes nothing that does not (invariant 3).
 */

export const marker = (releaseId: number, rev: number) => `<!-- store-note release=${releaseId} rev=${rev} -->`
const MARKER_RE = /<!--\s*store-note release=(\d+) rev=(\d+)\s*-->/

/** Which of our releases a body says it is, or null when it is not ours. */
export function markerOf(body: string | null | undefined): { release: number; rev: number } | null {
  const m = MARKER_RE.exec(body ?? '')
  return m ? { release: Number(m[1]), rev: Number(m[2]) } : null
}

export const withMarker = (body: string, releaseId: number, rev: number) => `${body.trimEnd()}\n\n${marker(releaseId, rev)}\n`

export class NotOurs extends Error {}
export class AlreadyReleased extends Error {
  constructor(
    message: string,
    readonly existing: { id: number; html_url: string } | null,
  ) {
    super(message)
  }
}

interface GhReleaseOut {
  id: number
  html_url: string
  body: string | null
  published_at: string | null
  tag_name: string
}

const http = (app: App): GitHubHttp => ({ token: () => app.secrets.githubToken() })

export async function createRelease(app: App, repo: string, rel: ReleaseRow, title: string, body: string, rev: number): Promise<GhReleaseOut> {
  try {
    return await ghSend<GhReleaseOut>(http(app), 'POST', `/repos/${repo}/releases`, {
      tag_name: rel.tag,
      target_commitish: rel.commit_sha,
      name: title,
      body: withMarker(body, rel.id, rev),
      draft: false,
      prerelease: false,
      make_latest: app.config.current.publish.make_latest,
    })
  } catch (err) {
    if (err instanceof GitHubError && err.status === 422) {
      // A 422 has several wordings for "that tag is taken", so ask what is there. Ours from an earlier
      // try whose answer was lost? Then adopt it; anyone else's stays theirs.
      const existing = await ghGet<GhReleaseOut>(http(app), `/repos/${repo}/releases/tags/${encodeURIComponent(rel.tag)}`).catch((e: unknown) => {
        if (e instanceof GitHubError && e.kind === 'notfound') return null
        throw e
      })
      if (existing && markerOf(existing.body)?.release === rel.id) return existing
      if (!existing && !JSON.stringify(err.body ?? '').includes('already_exists')) throw err
      throw new AlreadyReleased(`${rel.tag} already exists on ${repo}`, existing ? { id: existing.id, html_url: existing.html_url } : null)
    }
    throw err
  }
}

/** Replace the body of a release we published, after checking the live one still carries our marker. */
export async function updateRelease(app: App, repo: string, rel: ReleaseRow, title: string, body: string, rev: number): Promise<GhReleaseOut> {
  const live = await ghGet<GhReleaseOut>(http(app), `/repos/${repo}/releases/${rel.github_id}`)
  if (markerOf(live.body)?.release !== rel.id) throw new NotOurs(`the release on GitHub no longer carries Store Note's marker for #${rel.id}: someone edited it there, so Store Note leaves it alone`)
  return ghSend<GhReleaseOut>(http(app), 'PATCH', `/repos/${repo}/releases/${rel.github_id}`, { name: title, body: withMarker(body, rel.id, rev) })
}

/** Delete a release we published, and its tag. A release already gone is fine; one not ours is refused. */
export async function deleteRelease(app: App, repo: string, rel: ReleaseRow): Promise<void> {
  if (rel.github_id) {
    try {
      const live = await ghGet<GhReleaseOut>(http(app), `/repos/${repo}/releases/${rel.github_id}`)
      if (markerOf(live.body)?.release !== rel.id) throw new NotOurs(`the release on GitHub does not carry Store Note's marker for #${rel.id}: delete it on GitHub if you mean to`)
      await ghSend(http(app), 'DELETE', `/repos/${repo}/releases/${rel.github_id}`)
    } catch (err) {
      if (!(err instanceof GitHubError && err.kind === 'notfound')) throw err
    }
  }
  try {
    await ghSend(http(app), 'DELETE', `/repos/${repo}/git/refs/tags/${encodeURIComponent(rel.tag)}`)
  } catch (err) {
    if (!(err instanceof GitHubError && (err.kind === 'notfound' || err.status === 422))) throw err
  }
}
