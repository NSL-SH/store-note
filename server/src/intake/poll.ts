import { closeAlert, openAlert } from '../alerts/index.js'
import type { App } from '../context.js'
import { now } from '../db/index.js'
import { logEvent } from '../events.js'
import type { GhCommit } from '../github/client.js'
import { GitHubError } from '../github/http.js'
import { getOrigin, type OriginRow } from '../origins/index.js'
import { recordCommits, type CommitInfo } from './record.js'

export function toCommitInfo(c: GhCommit): CommitInfo {
  return {
    sha: c.sha,
    parent: c.parents[0]?.sha ?? null,
    message: c.commit.message,
    author: c.commit.author?.name ?? 'unknown',
    committed_at: c.commit.author?.date ?? c.commit.committer?.date ?? null,
    files: c.files ? c.files.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename])) : null,
  }
}

/**
 * One poll of one origin (architecture §5.1). First time: the watermark is the head and nothing
 * else (D8). Then every commit after the watermark, oldest first. A history that no longer contains
 * the watermark (a forced push) restarts from the merge base.
 */
export async function pollOrigin(app: App, origin: OriginRow): Promise<{ added: number; note: string }> {
  const { db } = app
  try {
    if (!origin.watermark_sha) {
      const head = await app.github.headSha(origin.repo, origin.ref)
      db.prepare('UPDATE origins SET watermark_sha = ?, last_poll_at = ?, last_error = NULL WHERE id = ?').run(head, now(), origin.id)
      logEvent(db, { code: 'WATERMARK_SET', subject: origin.id, message: `${origin.repo}@${origin.ref}: starting fresh at ${head.slice(0, 7)}; nothing before it is processed (D8)` })
      closeAlert(db, `intake.${origin.id}.stale`, 'polled')
      return { added: 0, note: `watermark set at ${head.slice(0, 7)}` }
    }
    const cmp = await app.github.compare(origin.repo, origin.watermark_sha, origin.ref)
    let added = 0
    let note = 'up to date'
    if (cmp.status === 'diverged' || cmp.status === 'behind') {
      const base = cmp.merge_base_commit.sha
      openAlert(db, 'intake.history-rewritten', `${origin.repo}@${origin.ref} was rewritten`, `The watermark ${origin.watermark_sha.slice(0, 7)} is no longer on ${origin.ref}; intake restarts from the merge base ${base.slice(0, 7)}. Published releases stay.`)
      logEvent(db, { level: 'warn', code: 'HISTORY_REWRITTEN', subject: origin.id, message: `watermark ${origin.watermark_sha.slice(0, 7)} not on ${origin.ref}; restarting from ${base.slice(0, 7)}` })
      if (cmp.status === 'diverged') {
        const after = await app.github.compare(origin.repo, base, origin.ref)
        const commits = after.commits.map(toCommitInfo)
        added = recordCommits(db, origin.id, commits, 'poll', commits.at(-1)?.sha ?? base)
      } else {
        db.prepare('UPDATE origins SET watermark_sha = ? WHERE id = ?').run(base, origin.id)
      }
      note = `history rewritten; ${added} commit(s) after the merge base`
    } else if (cmp.status === 'ahead' && cmp.commits.length) {
      const commits = cmp.commits.map(toCommitInfo)
      added = recordCommits(db, origin.id, commits, 'poll', commits.at(-1)!.sha)
      note = `${added} new commit(s)`
    }
    db.prepare('UPDATE origins SET last_poll_at = ?, last_error = NULL WHERE id = ?').run(now(), origin.id)
    closeAlert(db, `intake.${origin.id}.stale`, 'polled')
    if (added) logEvent(db, { code: 'COMMITS_RECORDED', subject: origin.id, message: `${added} commit(s) from a poll of ${origin.repo}@${origin.ref}` })
    return { added, note }
  } catch (err) {
    const msg = (err as Error).message
    db.prepare('UPDATE origins SET last_error = ? WHERE id = ?').run(msg, origin.id)
    const o = getOrigin(db, origin.id)
    const last = o?.last_poll_at ? Date.parse(o.last_poll_at) : 0
    const staleMs = 3 * app.config.current.intake.poll_min * 60_000
    if (Date.now() - last > staleMs) openAlert(db, `intake.${origin.id}.stale`, `${origin.repo}: no successful poll for ${Math.round((Date.now() - last) / 60_000) || '∞'} min`, msg)
    if (err instanceof GitHubError) logEvent(db, { level: 'warn', code: 'POLL_FAILED', subject: origin.id, message: msg })
    else throw err
    return { added: 0, note: `poll failed: ${msg}` }
  }
}
