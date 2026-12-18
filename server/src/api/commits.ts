import type { FastifyInstance } from 'fastify'
import { z } from 'zod/v3'
import type { App } from '../context.js'
import { runCommit } from '../intake/manual.js'
import { getCommit } from '../intake/record.js'
import { listOrigins } from '../origins/index.js'

export interface ChangeRow {
  id: number
  commit_id: number
  app: string
  kind: string
  old_version: string | null
  new_version: string | null
  images_json: string
  reason: string
  release_id: number | null
}

export function changesOf(app: App, commitIds: number[]): Map<number, ChangeRow[]> {
  const out = new Map<number, ChangeRow[]>()
  if (!commitIds.length) return out
  const rows = app.db.prepare(`SELECT * FROM changes WHERE commit_id IN (${commitIds.map(() => '?').join(',')}) ORDER BY id`).all(...commitIds) as ChangeRow[]
  for (const r of rows) out.set(r.commit_id, [...(out.get(r.commit_id) ?? []), r])
  return out
}

const shapeChange = (c: ChangeRow) => ({ ...c, images: JSON.parse(c.images_json), images_json: undefined })

export function listCommits(app: App, q: { origin?: string; app?: string; limit?: number; before?: number; only?: 'releases' | 'apps' }) {
  const where: string[] = []
  const args: unknown[] = []
  if (q.origin) {
    where.push('c.origin = ?')
    args.push(q.origin)
  }
  if (q.before) {
    where.push('c.id < ?')
    args.push(q.before)
  }
  if (q.app) {
    where.push('EXISTS (SELECT 1 FROM changes x WHERE x.commit_id = c.id AND lower(x.app) = lower(?))')
    args.push(q.app)
  }
  if (q.only === 'apps') where.push('EXISTS (SELECT 1 FROM changes x WHERE x.commit_id = c.id)')
  if (q.only === 'releases') where.push('EXISTS (SELECT 1 FROM changes x WHERE x.commit_id = c.id AND x.release_id IS NOT NULL)')
  const rows = app.db
    .prepare(`SELECT c.* FROM commits c ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.id DESC LIMIT ?`)
    .all(...args, Math.min(q.limit ?? 50, 500)) as { id: number; files: string | null }[]
  const ch = changesOf(app, rows.map((r) => r.id))
  return rows.map((r) => ({ ...r, files: r.files ? JSON.parse(r.files) : null, changes: (ch.get(r.id) ?? []).map(shapeChange) }))
}

export function commitDetail(app: App, id: number) {
  const r = getCommit(app.db, id)
  if (!r) return null
  const ch = changesOf(app, [id]).get(id) ?? []
  return { ...r, files: r.files ? JSON.parse(r.files) : null, changes: ch.map(shapeChange) }
}

export function registerCommitRoutes(f: FastifyInstance, app: App): void {
  f.get('/api/v1/origins', async () =>
    listOrigins(app.db, app.config.current.origins).map((o) => ({
      ...o,
      commits: (app.db.prepare('SELECT COUNT(*) AS n FROM commits WHERE origin = ?').get(o.id) as { n: number }).n,
      waiting: (app.db.prepare("SELECT COUNT(*) AS n FROM commits WHERE origin = ? AND state = 'new'").get(o.id) as { n: number }).n,
    })),
  )
  f.post('/api/v1/origins/:id/poll', async (req) => app.pollNow((req.params as { id: string }).id))

  f.get('/api/v1/commits', async (req) => {
    const q = z
      .object({ origin: z.string().optional(), app: z.string().optional(), limit: z.coerce.number().int().optional(), before: z.coerce.number().int().optional(), only: z.enum(['releases', 'apps']).optional() })
      .parse(req.query)
    return listCommits(app, q)
  })
  f.get('/api/v1/commits/:id', async (req, reply) => {
    const d = commitDetail(app, Number((req.params as { id: string }).id))
    return d ?? reply.code(404).send({ error: 'no such commit' })
  })
  f.post('/api/v1/commits/run', async (req, reply) => {
    const b = z.object({ origin: z.string(), sha: z.string().trim(), rerun: z.boolean().optional() }).safeParse(req.body)
    if (!b.success) return reply.code(400).send({ error: 'origin and sha are required' })
    try {
      return await runCommit(app, b.data.origin, b.data.sha, b.data.rerun)
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message })
    }
  })
}
