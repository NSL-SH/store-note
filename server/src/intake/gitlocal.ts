import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { GhCommit, GhCompare, GitHubClient } from '../github/client.js'

const run = promisify(execFile)

/**
 * The reads detect needs, from a local clone rather than the GitHub API (replay only): a
 * 300-commit replay costs ~1 000 API calls, past the unauthenticated limit. Tags come from
 * `git ls-remote` on the clone's remote, so "already released" matches what GitHub has.
 */
export class LocalGit implements Pick<GitHubClient, 'commit' | 'fileAt' | 'tagExists' | 'recentCommits' | 'compare' | 'headSha'> {
  private remoteTags: Set<string> | null = null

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

  async tagExists(_repo: string, tag: string): Promise<boolean> {
    if (!this.remoteTags) {
      const out = await this.git(['ls-remote', '--tags', '--refs', 'origin'])
      this.remoteTags = new Set(out.split('\n').map((l) => l.split('\trefs/tags/')[1]).filter((t): t is string => !!t))
    }
    return this.remoteTags.has(tag)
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
