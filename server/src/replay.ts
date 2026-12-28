/**
 * Dry run over past commits (implementation §5 "Replay"): intake, detection and gathering (and,
 * with --write, the writer) into a scratch volume. Never publishes: the scratch config is disarmed
 * and replay never calls the publish step.
 *
 *   npm run replay -- --origin yundera --last 300 [--data /tmp/replay] [--write N]
 *   npm run replay -- --origin yundera --since <sha>
 *   … --sources                 resolve every relevant image's source, report per registry
 *   … --write 5                 write the newest 5 notes into <data>/notes/<tag>.md. The real agent
 *                               calls back on STORE_NOTE_PORT, at STORE_NOTE_CALLBACK_URL
 *   … --gather immich-v1.2,…    build the facts of these releases (tags or ids) and print them
 *
 *   npm run replay -- --origin yundera --last 300 --clone ../YunderaAppStore   # no API quota
 *
 * Without --clone it reads GitHub with STORE_NOTE_GITHUB_TOKEN (60 requests an hour without one).
 */
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { ConfigStore } from './config/index.js'
import type { App } from './context.js'
import { openDb } from './db/index.js'
import { loadEnv } from './env.js'
import { GitHubClient } from './github/client.js'
import { rateState } from './github/http.js'
import { toCommitInfo } from './intake/poll.js'
import { recordCommits } from './intake/record.js'
import { getOrigin, syncOrigins } from './origins/index.js'
import { Pipeline } from './pipeline/index.js'
import { Secrets } from './secrets.js'
import { SETTING, setSetting } from './settings.js'
import { ProtocolStore } from './protocol/index.js'
import { SessionRegistry } from './sessions/session.js'
import { driverFor } from './inference/index.js'
import { SourcesFile } from './gather/sources.js'
import { LocalGit } from './intake/gitlocal.js'
import { replayStages } from './replay-stages.js'

const { values } = parseArgs({
  options: {
    origin: { type: 'string', default: 'yundera' },
    last: { type: 'string' },
    since: { type: 'string' },
    data: { type: 'string' },
    write: { type: 'string' },
    gather: { type: 'string' },
    sources: { type: 'boolean', default: false },
    clone: { type: 'string' },
  },
})

async function main() {
  const write = values.write === undefined ? 0 : Number(values.write)
  if (!Number.isInteger(write) || write < 0) throw new Error('--write takes a number of releases, e.g. --write 5')
  const dataDir = values.data ?? mkdtempSync(join(tmpdir(), 'store-note-replay-'))
  mkdirSync(dataDir, { recursive: true })
  const env = loadEnv({ ...process.env, STORE_NOTE_DATA_DIR: dataDir })
  const db = openDb(join(dataDir, 'store-note.db'))
  const config = new ConfigStore(join(dataDir, 'config.yaml'), env)
  config.update(['publish'], { armed: false })
  syncOrigins(db, config.current.origins)
  if (env.seed.inferenceBearer) setSetting(db, SETTING.inferenceBearer, env.seed.inferenceBearer)
  SourcesFile.in(dataDir).ensure(env.seedDir)
  const token = env.seed.githubToken
  const api = new GitHubClient({ token: () => token })
  let github: GitHubClient = api
  if (values.clone) {
    const local = new LocalGit(values.clone)
    await local.fetch(config.current.origins.find((o) => o.id === values.origin)?.ref ?? 'main')
    // Commit and file reads from the clone; anything else (upstream releases in M2) from the API.
    github = Object.assign(Object.create(api) as GitHubClient, {
      commit: local.commit.bind(local),
      fileAt: local.fileAt.bind(local),
      tagExists: local.tagExists.bind(local),
      recentCommits: local.recentCommits.bind(local),
      compare: local.compare.bind(local),
      headSha: local.headSha.bind(local),
      matchingTags: local.matchingTags.bind(local),
      commitsForPath: local.commitsForPath.bind(local),
      repoExists: local.repoExists.bind(local),
    })
  }
  const protocol = new ProtocolStore(dataDir, env.seedDir)
  protocol.ensure()
  const app: App = {
    db, env, config, secrets: new Secrets(dataDir), github, protocol,
    sessions: new SessionRegistry(),
    driver: () => driverFor(config.current, db),
    kick: () => {},
    pollNow: async () => ({ added: 0, note: '' }),
  }
  const origin = getOrigin(db, values.origin!)
  if (!origin) throw new Error(`no store "${values.origin}" (STORE_NOTE_ORIGINS)`)

  const commits = values.since
    ? (await github.compare(origin.repo, values.since, origin.ref)).commits
    : await github.recentCommits(origin.repo, origin.ref, Number(values.last ?? 100))
  recordCommits(db, origin.id, commits.map(toCommitInfo), 'replay')
  console.log(`replay into ${dataDir}: ${commits.length} commits of ${origin.repo}@${origin.ref}${values.clone ? ` (from ${values.clone})` : token ? '' : ' (no token: 60 requests/hour)'}`)

  const pipeline = new Pipeline(app)
  const n = await pipeline.detectPending()
  console.log(`detected ${n} commit(s)`)

  const kinds = db.prepare('SELECT kind, COUNT(*) AS n FROM changes GROUP BY kind ORDER BY n DESC').all() as { kind: string; n: number }[]
  console.log('\nchanges by kind:', kinds.map((k) => `${k.kind} ${k.n}`).join(' · '))
  const waiting = db.prepare("SELECT COUNT(*) AS n FROM commits WHERE state != 'done'").get() as { n: number }
  if (waiting.n) console.log(`${waiting.n} commit(s) not done:`, db.prepare("SELECT sha, state, reason FROM commits WHERE state != 'done' LIMIT 10").all())
  const rel = db.prepare('SELECT r.tag, r.kind, r.old_version, r.commit_sha FROM releases r ORDER BY r.id').all() as { tag: string; kind: string; old_version: string | null; commit_sha: string }[]
  console.log(`\nreleases that would be written (${rel.length}):`)
  for (const r of rel) console.log(`  ${r.tag.padEnd(40)} ${r.kind.padEnd(5)} from ${r.old_version ?? '—'}  @${r.commit_sha.slice(0, 7)}`)
  const skipped = db.prepare("SELECT app, kind, reason FROM changes WHERE kind IN ('component', 'error', 'downgrade') OR (kind IN ('new','bump') AND release_id IS NULL) ORDER BY id").all() as { app: string; kind: string; reason: string }[]
  console.log(`\nnot released (${skipped.length}):`)
  for (const s of skipped) console.log(`  ${s.app.padEnd(24)} ${s.kind.padEnd(10)} ${s.reason}`)

  await replayStages(app, { sources: values.sources!, gather: values.gather ? values.gather.split(',') : [], write })
  const rs = rateState()
  console.log(`\nGitHub rate: ${rs.remaining ?? '?'} of ${rs.limit ?? '?'} left`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
