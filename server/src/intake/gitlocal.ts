import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { GhCommit, GhCompare, GitHubClient } from '../github/client.js'

const run = promisify(execFile)

/**
 * The reads detect needs, from a local clone rather than the GitHub API (replay only): a
 * 300-commit replay costs ~1 000 API calls, past the unauthenticated limit. Tags come from
 * `git ls-remote` on the clone's remote, so "already released" matches what GitHub has.
 */
export class LocalGit implements Pick<GitHubClient, 'commit' | 'fileAt' | 'tagExists' | 'recentCommits' | 'compare' | 'headSha' | 'matchingTags' | 'commitsForPath' | 'repoExists'> {
  private remoteTags: Map<string, string> | null = null

  constructor(readonly dir: string) {}

  private async git(args: string[], maxBuffer = 64 * 1024 * 1024): Promise<string> {
    const { stdout } = await run('git', ['-C', this.dir, ...args], { maxBuffer, encoding: 'utf8' })
    return stdout
  }

  async fetch(ref: string): Promise<void> {
    await this.git(['fetch', '--quiet', 'origin', ref])
  }

  async headSha(_repo: string, ref: string): Promise<string> {
    return (await this.git(['rev-parse', `origin/${ref}`])).trim()
  }

  async commit(_repo: string, sha: string): Promise<GhCommit> {
    const out = await this.git(['show', '--no-patch', '--format=%H%x00%P%x00%an%x00%aI%x00%B', sha])
    const [full, parents, author, date, ...msg] = out.split('\0')
    const parentList = parents!.trim() ? parents!.trim().split(' ') : []
    const diff = await this.git(['diff-tree', '--no-commit-id', '-r', '--name-status', '-M', ...(parentList[0] ? [parentList[0], full!] : ['--root', full!])])
    const files = diff
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [status, a, b] = l.split('\t')
        return status!.startsWith('R') ? { filename: b!, previous_filename: a!, status: 'renamed' } : { filename: a!, status: status! }
      })
    return { sha: full!, commit: { message: msg.join('\0').trim(), author: { name: author!, date: date! } }, parents: parentList.map((p) => ({ sha: p })), files }
  }

  async fileAt(_repo: string, path: string, ref: string): Promise<string | null> {
    try {
      return await this.git(['show', `${ref}:${path}`])
    } catch {
      return null
    }
  }

  private async tagMap(): Promise<Map<string, string>> {
    if (!this.remoteTags) {
      const out = await this.git(['ls-remote', '--tags', '--refs', 'origin'])
      this.remoteTags = new Map(
        out
          .split('\n')
          .map((l) => l.split('\trefs/tags/'))
          .filter((p): p is [string, string] => p.length === 2)
          .map(([sha, tag]) => [tag, sha]),
      )
    }
    return this.remoteTags
  }

  async tagExists(_repo: string, tag: string): Promise<boolean> {
    return (await this.tagMap()).has(tag)
  }

  async matchingTags(_repo: string, prefix: string): Promise<{ tag: string; sha: string }[]> {
    return [...(await this.tagMap())].filter(([t]) => t.startsWith(prefix)).map(([tag, sha]) => ({ tag, sha }))
  }

  async commitsForPath(_repo: string, path: string, ref: string, n = 30): Promise<GhCommit[]> {
    const shas = (await this.git(['log', '--format=%H', '-n', String(n), ref, '--', path])).split('\n').filter(Boolean)
    return Promise.all(shas.map((s) => this.commit('', s)))
  }

  /** Whether github.com/<repo> exists, by git rather than the API (no quota, no credential prompt). */
  async repoExists(repo: string): Promise<boolean> {
    try {
      await run('git', ['-c', 'credential.helper=', 'ls-remote', '--exit-code', `https://github.com/${repo}.git`, 'HEAD'], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }, timeout: 20_000 })
      return true
    } catch {
      return false
    }
  }

  async recentCommits(_repo: string, ref: string, n: number): Promise<GhCommit[]> {
    const shas = (await this.git(['rev-list', '--first-parent', '-n', String(n), `origin/${ref}`])).split('\n').filter(Boolean).reverse()
    return Promise.all(shas.map((s) => this.commit('', s)))
  }

  async compare(_repo: string, base: string, head: string): Promise<GhCompare> {
    const shas = (await this.git(['rev-list', '--reverse', '--first-parent', `${base}..origin/${head}`])).split('\n').filter(Boolean)
    const commits = await Promise.all(shas.map((s) => this.commit('', s)))
    return { status: 'ahead', ahead_by: commits.length, behind_by: 0, total_commits: commits.length, merge_base_commit: { sha: base }, commits }
  }
}
