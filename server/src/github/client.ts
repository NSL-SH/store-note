import { GitHubError, ghGet, type GitHubHttp } from './http.js'

/** The read side of GitHub, as the pipeline needs it. Every call is a GET (see http.ts). */

export interface GhCommit {
  sha: string
  commit: { message: string; author: { name: string; date: string } | null; committer?: { date: string } | null }
  parents: { sha: string }[]
  files?: { filename: string; status: string; previous_filename?: string }[]
}

export interface GhCompare {
  status: 'ahead' | 'behind' | 'identical' | 'diverged'
  ahead_by: number
  behind_by: number
  total_commits: number
  merge_base_commit: { sha: string }
  commits: GhCommit[]
}

export interface GhRelease {
  id: number
  tag_name: string
  name: string | null
  body: string | null
  html_url: string
  published_at: string | null
  draft: boolean
}

export interface GhRepoRelease {
  tag_name: string
  name: string | null
  body: string | null
  html_url: string
  published_at: string | null
  prerelease: boolean
  draft: boolean
}

export class GitHubClient {
  constructor(readonly http: GitHubHttp) {}

  headSha(repo: string, ref: string): Promise<string> {
    return ghGet<GhCommit>(this.http, `/repos/${repo}/commits/${encodeURIComponent(ref)}`).then((c) => c.sha)
  }

  commit(repo: string, sha: string): Promise<GhCommit> {
    return ghGet<GhCommit>(this.http, `/repos/${repo}/commits/${sha}`)
  }

  /** The commits after `base` up to `head`, oldest first, past the 250 the first page carries. */
  async compare(repo: string, base: string, head: string): Promise<GhCompare> {
    const first = await ghGet<GhCompare>(this.http, `/repos/${repo}/compare/${base}...${encodeURIComponent(head)}?per_page=100`)
    const commits = [...first.commits]
    for (let page = 2; commits.length < first.total_commits && page <= 50; page++) {
      const next = await ghGet<GhCompare>(this.http, `/repos/${repo}/compare/${base}...${encodeURIComponent(head)}?per_page=100&page=${page}`)
      if (!next.commits.length) break
      commits.push(...next.commits)
    }
    return { ...first, commits }
  }

  /** The newest `n` commits on `ref`, oldest first (replay). */
  async recentCommits(repo: string, ref: string, n: number): Promise<GhCommit[]> {
    const out: GhCommit[] = []
    for (let page = 1; out.length < n && page <= 20; page++) {
      const batch = await ghGet<GhCommit[]>(this.http, `/repos/${repo}/commits?sha=${encodeURIComponent(ref)}&per_page=100&page=${page}`)
      if (!batch.length) break
      out.push(...batch)
    }
    return out.slice(0, n).reverse()
  }

  /** A file's text at a ref, or null when it does not exist there. */
  async fileAt(repo: string, path: string, ref: string): Promise<string | null> {
    try {
      return await ghGet<string>(this.http, `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`, { raw: true })
    } catch (err) {
      if (err instanceof GitHubError && err.kind === 'notfound') return null
      throw err
    }
  }

  /** Paths under `dir` at `ref` (one level), or [] when the directory does not exist. */
  async listDir(repo: string, dir: string, ref: string): Promise<{ name: string; path: string; type: string }[]> {
    try {
      return await ghGet(this.http, `/repos/${repo}/contents/${dir.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`)
    } catch (err) {
      if (err instanceof GitHubError && err.kind === 'notfound') return []
      throw err
    }
  }

  async tagExists(repo: string, tag: string): Promise<boolean> {
    try {
      await ghGet(this.http, `/repos/${repo}/git/ref/tags/${encodeURIComponent(tag)}`)
      return true
    } catch (err) {
      if (err instanceof GitHubError && err.kind === 'notfound') return false
      throw err
    }
  }

  async releaseByTag(repo: string, tag: string): Promise<GhRelease | null> {
    try {
      return await ghGet<GhRelease>(this.http, `/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`)
    } catch (err) {
      if (err instanceof GitHubError && err.kind === 'notfound') return null
      throw err
    }
  }

  async releaseById(repo: string, id: number): Promise<GhRelease | null> {
    try {
      return await ghGet<GhRelease>(this.http, `/repos/${repo}/releases/${id}`)
    } catch (err) {
      if (err instanceof GitHubError && err.kind === 'notfound') return null
      throw err
    }
  }

  /** Releases of any public repository, newest first, up to `max`. */
  async releases(repo: string, max = 100): Promise<GhRepoRelease[]> {
    const out: GhRepoRelease[] = []
    for (let page = 1; out.length < max && page <= 5; page++) {
      const batch = await ghGet<GhRepoRelease[]>(this.http, `/repos/${repo}/releases?per_page=100&page=${page}`)
      out.push(...batch)
      if (batch.length < 100) break
    }
    return out.slice(0, max)
  }

  async tags(repo: string, max = 100): Promise<string[]> {
    const batch = await ghGet<{ name: string }[]>(this.http, `/repos/${repo}/tags?per_page=${Math.min(max, 100)}`)
    return batch.map((t) => t.name)
  }

  /** Tags starting with `prefix`, with the commit each points at (lightweight tags, as releases make). */
  async matchingTags(repo: string, prefix: string): Promise<{ tag: string; sha: string }[]> {
    const refs = await ghGet<{ ref: string; object: { sha: string; type: string } }[]>(this.http, `/repos/${repo}/git/matching-refs/tags/${encodeURIComponent(prefix)}`)
    return refs.map((r) => ({ tag: r.ref.replace(/^refs\/tags\//, ''), sha: r.object.sha }))
  }

  /** Commits on `ref` that touched `path`, newest first. */
  async commitsForPath(repo: string, path: string, ref: string, n = 30): Promise<GhCommit[]> {
    return ghGet<GhCommit[]>(this.http, `/repos/${repo}/commits?sha=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}&per_page=${Math.min(n, 100)}`)
  }

  async repoExists(repo: string): Promise<boolean> {
    try {
      await ghGet(this.http, `/repos/${repo}`)
      return true
    } catch (err) {
      if (err instanceof GitHubError && err.kind === 'notfound') return false
      throw err
    }
  }

  /** What the token can do: scopes (classic) or nothing (fine-grained), and who it is. */
  async whoami(): Promise<{ login: string } | null> {
    if (!this.http.token()) return null
    return ghGet<{ login: string }>(this.http, '/user')
  }

  /** Whether the token can push to `repo` (needed to create releases). */
  async canPush(repo: string): Promise<boolean> {
    const r = await ghGet<{ permissions?: { push?: boolean } }>(this.http, `/repos/${repo}`, { tokenOnly: true })
    return !!r.permissions?.push
  }
}
