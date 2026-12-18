import type { App } from '../context.js'
import { getOrigin } from '../origins/index.js'
import { findCommit, recordCommits } from './record.js'
import { toCommitInfo } from './poll.js'

/**
 * *Run commit* (architecture §5.1): record a commit of a configured origin, whatever the
 * watermark says, and have it detected in the foreground. A commit already processed runs again
 * only with `rerun`; releases that already exist are shown, never redone.
 */
export async function runCommit(app: App, originId: string, sha: string, rerun = false): Promise<{ commit_id: number; note: string }> {
  const origin = getOrigin(app.db, originId)
  if (!origin || !app.config.current.origins.some((o) => o.id === originId)) throw new Error(`no configured store "${originId}"`)
  if (!/^[0-9a-f]{4,40}$/i.test(sha)) throw new Error('a commit sha is 4 to 40 hex characters')
  const known = findCommit(app.db, originId, sha.toLowerCase())
  if (known) {
    if (known.state === 'new') return { commit_id: known.id, note: 'already waiting to be detected' }
    if (!rerun) return { commit_id: known.id, note: `already processed (${known.reason ?? known.state}); ask for a re-run to detect it again` }
    app.db.prepare("UPDATE commits SET state = 'new', via = 'manual', reason = NULL, done_at = NULL WHERE id = ?").run(known.id)
    app.kick()
    return { commit_id: known.id, note: 're-run queued' }
  }
  const c = await app.github.commit(origin.repo, sha)
  recordCommits(app.db, originId, [toCommitInfo(c)], 'manual')
  app.kick()
  return { commit_id: findCommit(app.db, originId, c.sha)!.id, note: 'recorded and queued' }
}
