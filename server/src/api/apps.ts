import type { FastifyInstance } from 'fastify'
import { z } from 'zod/v3'
import type { App } from '../context.js'
import { parseImageRef } from '../detect/compose.js'
import { latestFacts } from '../gather/index.js'
import { resolveSource, SourcesFile } from '../gather/sources.js'
import { GitHubError } from '../github/http.js'
import { RegistryError } from '../gather/registry.js'

/** An app is `<origin>~<Name>` in URLs: the directory name keeps its case. */
const splitKey = (key: string) => {
  const i = key.indexOf('~')
  return i > 0 ? { origin: key.slice(0, i), app: key.slice(i + 1) } : null
}

export function listApps(app: App, q: { search?: string } = {}) {
  const rows = app.db
    .prepare(
      `SELECT c.origin, x.app,
              COUNT(*) AS changes,
              MAX(c.id) AS last_commit_id,
              (SELECT kind FROM changes x2 JOIN commits c2 ON c2.id = x2.commit_id WHERE c2.origin = c.origin AND x2.app = x.app ORDER BY x2.id DESC LIMIT 1) AS last_kind,
              (SELECT committed_at FROM commits c3 WHERE c3.id = MAX(c.id)) AS last_at
       FROM changes x JOIN commits c ON c.id = x.commit_id
       ${q.search ? 'WHERE lower(x.app) LIKE ?' : ''}
       GROUP BY c.origin, x.app ORDER BY last_commit_id DESC LIMIT 500`,
    )
    .all(...(q.search ? [`%${q.search.toLowerCase()}%`] : [])) as { origin: string; app: string; changes: number; last_kind: string; last_at: string | null }[]
  const rel = app.db.prepare('SELECT id, tag, version, state, updated_at FROM releases WHERE origin = ? AND app = ? ORDER BY id DESC LIMIT 1')
  const count = app.db.prepare('SELECT COUNT(*) AS n FROM releases WHERE origin = ? AND app = ?')
  return rows.map((r) => ({
    key: `${r.origin}~${r.app}`,
    ...r,
    releases: (count.get(r.origin, r.app) as { n: number }).n,
    last_release: rel.get(r.origin, r.app) ?? null,
  }))
}

export function appDetail(app: App, key: string) {
  const k = splitKey(key)
  if (!k) return null
  const releases = app.db.prepare('SELECT id, tag, version, old_version, kind, state, reason, url, created_at, updated_at FROM releases WHERE origin = ? AND app = ? ORDER BY id DESC').all(k.origin, k.app) as { id: number }[]
  const changes = app.db
    .prepare(
      `SELECT x.id, x.kind, x.old_version, x.new_version, x.reason, x.release_id, x.images_json, c.id AS commit_id, c.sha, c.message, c.committed_at
       FROM changes x JOIN commits c ON c.id = x.commit_id WHERE c.origin = ? AND x.app = ? ORDER BY x.id DESC LIMIT 100`,
    )
    .all(k.origin, k.app) as { images_json: string }[]
  if (!releases.length && !changes.length) return null
  const facts = releases.length ? latestFacts(app, releases[0]!.id) : null
  return {
    key,
    ...k,
    releases,
    changes: changes.map(({ images_json, ...c }) => ({ ...c, images: JSON.parse(images_json) })),
    facts: facts ? { release_id: releases[0]!.id, created_at: facts.created_at, components: facts.facts.components, sources: facts.facts.sources, missing: facts.facts.missing } : null,
  }
}

export function registerAppRoutes(f: FastifyInstance, app: App): void {
  f.get('/api/v1/apps', async (req) => listApps(app, z.object({ search: z.string().optional() }).parse(req.query)))
  f.get('/api/v1/apps/:key', async (req, reply) => appDetail(app, (req.params as { key: string }).key) ?? reply.code(404).send({ error: 'no such app' }))

  const sources = () => SourcesFile.in(app.env.dataDir)
  f.get('/api/v1/sources', async () => ({
    text: sources().text(),
    resolved: app.db.prepare('SELECT image, repo, via, detail, checked_at FROM source_cache ORDER BY image').all(),
  }))
  f.put('/api/v1/sources', async (req, reply) => {
    const b = z.object({ text: z.string().max(200_000) }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'text is required' })
    try {
      sources().save(b.data.text)
      return { ok: true, entries: Object.keys(sources().entries()).length }
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message })
    }
  })
  /** Resolve one image now, past the cache: to check a sources.yaml entry or a fixed label. */
  f.post('/api/v1/sources/resolve', async (req, reply) => {
    const b = z.object({ image: z.string().min(1).max(300) }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'image is required' })
    const ref = parseImageRef(b.data.image.includes(':') || b.data.image.includes('@') ? b.data.image : `${b.data.image}:latest`)
    try {
      return await resolveSource(app, ref, { fresh: true })
    } catch (err) {
      if (err instanceof GitHubError || err instanceof RegistryError) return reply.code(502).send({ error: err.message })
      throw err
    }
  })
}
