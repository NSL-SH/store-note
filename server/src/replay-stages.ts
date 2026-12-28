import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Fastify from 'fastify'
import { registerWs } from './api/ws.js'
import type { App } from './context.js'
import { parseCompose } from './detect/compose.js'
import { GatherDeferred, gather, relevantImages, type Facts } from './gather/index.js'
import { resolveSource } from './gather/sources.js'
import { getOrigin } from './origins/index.js'
import type { ReleaseRow } from './releases/index.js'
import { summarizeUsage } from './usage/index.js'
import { writeRelease } from './writer/index.js'

/** The later stages a replay runs on demand: source resolution, gathering (M2), writing (M3). */
export async function replayStages(app: App, opts: { sources: boolean; gather: string[]; write: number }): Promise<void> {
  const releases = app.db.prepare('SELECT * FROM releases ORDER BY id').all() as ReleaseRow[]
  if (opts.sources) await sourcesReport(app, releases)
  for (const want of opts.gather) {
    const rel = releases.find((r) => r.tag === want || String(r.id) === want)
    if (!rel) {
      console.log(`\n${want}: no such release in this replay`)
      continue
    }
    try {
      const { facts, sha256 } = await gather(app, rel)
      console.log(`\n=== facts of ${rel.tag} (sha256 ${sha256.slice(0, 12)}) ===`)
      printFacts(facts)
    } catch (err) {
      console.log(`\n${rel.tag}: ${err instanceof GatherDeferred ? 'deferred (infrastructure)' : 'failed'}: ${(err as Error).message}`)
    }
  }
  if (opts.write > 0) await writeWithTools(app, opts.write)
}

/** The agent reaches the session tools over HTTP, so they are served while the writer runs. */
async function writeWithTools(app: App, n: number): Promise<void> {
  const f = Fastify()
  registerWs(f, app)
  await f.listen({ port: app.env.port, host: app.env.host })
  try {
    const cfg = app.config.current
    console.log(`\nwriting with the ${cfg.inference.driver} driver; session tools on port ${app.env.port}, called back at ${cfg.callback_url}`)
    await writeNotes(app, n)
  } finally {
    await f.close()
  }
}

/**
 * Write the newest `n` releases without a note, one at a time, each into `notes/<tag>.md` in the
 * scratch volume. Stops at the first infrastructure failure: the next release would meet it too.
 */
export async function writeNotes(app: App, n: number): Promise<ReleaseRow[]> {
  const due = app.db.prepare("SELECT id FROM releases WHERE state IN ('pending', 'retry') ORDER BY id DESC LIMIT ?").all(n) as { id: number }[]
  const dir = join(app.env.dataDir, 'notes')
  mkdirSync(dir, { recursive: true })
  const done: ReleaseRow[] = []
  for (const { id } of due) {
    const r = await writeRelease(app, id)
    done.push(r)
    const rev = app.db.prepare('SELECT body FROM revisions WHERE release_id = ? ORDER BY n DESC LIMIT 1').get(id) as { body: string } | undefined
    if (rev) writeFileSync(join(dir, `${r.tag}.md`), rev.body)
    console.log(`  ${r.tag.padEnd(40)} ${r.state}${r.reason ? `: ${r.reason}` : ''}`)
    const last = app.db.prepare('SELECT outcome FROM sessions WHERE release_id = ? ORDER BY rowid DESC LIMIT 1').get(id) as { outcome: string | null } | undefined
    if (r.state === 'retry' && last?.outcome === 'infra') {
      console.log('  stopped: an infrastructure failure, not the note')
      break
    }
  }
  const t = summarizeUsage(app.db).totals
  console.log(`${done.filter((r) => r.state === 'ready').length} of ${due.length} ready; notes in ${dir}; ${t.calls} session(s), $${t.cost_usd.toFixed(2)}`)
  return done
}

async function sourcesReport(app: App, releases: ReleaseRow[]): Promise<void> {
  const byRegistry = new Map<string, Record<string, number>>()
  const misses: string[] = []
  const seen = new Set<string>()
  for (const rel of releases) {
    const origin = getOrigin(app.db, rel.origin)!
    const path = `${origin.apps_path}/${rel.app}/docker-compose.yml`
    const text = await app.github.fileAt(origin.repo, path, rel.commit_sha)
    if (!text) continue
    const parent = (await app.github.commit(origin.repo, rel.commit_sha)).parents[0]?.sha
    const beforeText = parent ? await app.github.fileAt(origin.repo, path, parent) : null
    for (const { image } of relevantImages(parseCompose(text), beforeText ? parseCompose(beforeText) : null, rel.kind)) {
      const key = `${image.registry}/${image.repository}`
      if (seen.has(key)) continue
      seen.add(key)
      let via = 'error'
      try {
        const s = await resolveSource(app, image)
        via = s.via
        if (!s.repo) misses.push(`${s.image}: ${s.detail}`)
      } catch (err) {
        misses.push(`${key}: ${(err as Error).message}`)
      }
      const reg = image.registry === 'lscr.io' ? 'lscr.io (ghcr)' : image.registry
      const row = byRegistry.get(reg) ?? {}
      row[via] = (row[via] ?? 0) + 1
      byRegistry.set(reg, row)
    }
  }
  console.log(`\nsource resolution over ${seen.size} distinct images:`)
  for (const [reg, row] of [...byRegistry].sort((a, b) => total(b[1]) - total(a[1]))) {
    const n = total(row)
    const found = n - (row.none ?? 0) - (row.error ?? 0)
    console.log(`  ${reg.padEnd(24)} ${String(found).padStart(3)}/${String(n).padEnd(3)} (${Math.round((100 * found) / n)}%)  ${Object.entries(row).map(([k, v]) => `${k} ${v}`).join(' · ')}`)
  }
  console.log(`\nunresolved (${misses.length}):`)
  for (const m of misses) console.log(`  ${m}`)
}

const total = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0)

function printFacts(f: Facts): void {
  console.log(`${f.release.title} (${f.release.kind}${f.release.old_version ? ` from ${f.release.old_version}` : ''}) @${f.release.commit.sha.slice(0, 7)}`)
  console.log(`app: ${f.app.tagline ?? ''} · ${f.app.architectures.join('/')} · version from ${f.app.version_from} · sso ${f.app.sso}`)
  console.log('components:')
  for (const c of f.components) console.log(`  ${c.moved ? '*' : ' '} ${c.service.padEnd(24)} ${c.image.padEnd(48)} ${c.before ?? '∅'} → ${c.after ?? '∅'}${c.infra ? ' (infra)' : ''}${c.own ? ' (own)' : ''}`)
  if (f.carried.length) console.log(`carried: ${f.carried.map((c) => c.sha.slice(0, 7)).join(', ')}`)
  console.log(`previous: ${f.previous_release?.tag ?? '—'}`)
  for (const s of f.sources) console.log(`source ${s.image} → ${s.repo ?? '∅'} via ${s.via} (${s.detail})`)
  for (const u of f.upstream) console.log(`upstream ${u.repo} ${u.from ?? '∅'}→${u.to}: ${u.releases.map((r) => `${r.tag} (${r.body.length}c)`).join(', ') || '—'}${u.note ? ` · ${u.note}` : ''}`)
  if (f.own_commits.length) console.log(`own commits: ${f.own_commits.length}`)
  for (const m of f.missing) console.log(`missing: ${m}`)
}
