import { z } from 'zod/v3'
import { zodToJsonSchema } from 'zod-to-json-schema'
import { appDetail, listApps } from '../api/apps.js'
import { commitDetail, listCommits } from '../api/commits.js'
import { listReleases } from '../api/releases.js'
import type { App } from '../context.js'
import { listEvents } from '../events.js'
import { runCommit } from '../intake/manual.js'
import { getOrigin } from '../origins/index.js'
import { regenerate, releaseDetail, skip } from '../releases/actions.js'
import { statusReport } from '../status/index.js'
import { summarizeUsage } from '../usage/index.js'

/**
 * One registry behind the admin MCP and the chat (Lamplighter's shape, architecture §8.2–8.3).
 * Every tool here can be reached by the MCP unless `scope: 'chat'`; `readOnly` ones are all the
 * MCP keeps when `admin_mcp.read_only` is set. None of them can arm publishing, publish, unpublish,
 * or read or change the token or the webhook secret (invariant 11, tested): those are person-only
 * routes in Settings and on the Release page.
 */

export interface AdminTool<S extends z.ZodObject<z.ZodRawShape> = z.ZodObject<z.ZodRawShape>> {
  name: string
  title: string
  description: string
  schema: S
  scope: 'both' | 'chat'
  readOnly?: boolean
  /** The word the operator must type in the chat to let this tool run. */
  confirm?: (input: z.infer<S>) => string
  run(app: App, input: z.infer<S>, caller: string): Promise<unknown>
}

function tool<S extends z.ZodObject<z.ZodRawShape>>(t: AdminTool<S>): AdminTool {
  return t as unknown as AdminTool
}

const STATES = ['pending', 'gathering', 'writing', 'checking', 'ready', 'needs-attention', 'retry', 'published', 'skipped', 'already-released', 'active'] as const

export const ADMIN_TOOLS: AdminTool[] = [
  tool({
    name: 'get_status', title: 'Status', scope: 'both', readOnly: true,
    description: 'Agent probe, GitHub budget, stores with their last poll and hook, the release queue by state, releases needing attention, and open alerts.',
    schema: z.object({}),
    async run(app) {
      const { events: _e, recent_alerts: _r, ...s } = statusReport(app)
      return s
    },
  }),
  tool({
    name: 'list_releases', title: 'List releases', scope: 'both', readOnly: true,
    description: 'Releases, newest first, filtered by state (active = pending/gathering/writing/checking/retry) and app name.',
    schema: z.object({ state: z.enum(STATES).optional(), app: z.string().optional(), limit: z.number().int().min(1).max(200).optional() }),
    async run(app, q) {
      return listReleases(app, { ...q, limit: q.limit ?? 50 })
    },
  }),
  tool({
    name: 'get_release', title: 'Release detail', scope: 'both', readOnly: true,
    description: 'One release: state and reason, the current note, every revision with its check, the writer sessions, and the facts the writer was given (missing facts included).',
    schema: z.object({ id: z.number().int() }),
    async run(app, { id }) {
      const d = releaseDetail(app, id)
      if (!d) throw new Error(`no release #${id}`)
      return { ...d, facts: d.facts ? { sha256: d.facts.sha256, missing: d.facts.facts.missing, facts: d.facts.facts } : null }
    },
  }),
  tool({
    name: 'list_commits', title: 'List commits', scope: 'both', readOnly: true,
    description: 'Store commits Store Note saw, newest first, each with what it decided per app it touched (new, bump, component, metadata, removed, …) and why. Filter by app to answer "why no release for X".',
    schema: z.object({ origin: z.string().optional(), app: z.string().optional(), limit: z.number().int().min(1).max(200).optional() }),
    async run(app, q) {
      return listCommits(app, { ...q, limit: q.limit ?? 30 })
    },
  }),
  tool({
    name: 'get_commit', title: 'Commit detail', scope: 'both', readOnly: true,
    description: 'One commit by id: message, author, and every change with its kind, versions, images and reason.',
    schema: z.object({ id: z.number().int() }),
    async run(app, { id }) {
      const d = commitDetail(app, id)
      if (!d) throw new Error(`no commit #${id}`)
      return d
    },
  }),
  tool({
    name: 'list_apps', title: 'List apps', scope: 'both', readOnly: true,
    description: 'Apps seen in the stores, with their latest version and release.',
    schema: z.object({ search: z.string().optional() }),
    async run(app, q) {
      return listApps(app, q)
    },
  }),
  tool({
    name: 'get_app', title: 'App detail', scope: 'both', readOnly: true,
    description: 'One app by key "<store>~<AppDir>": its releases, changes and resolved upstream sources.',
    schema: z.object({ key: z.string() }),
    async run(app, { key }) {
      const d = appDetail(app, key)
      if (!d) throw new Error(`no app ${key}`)
      return d
    },
  }),
  tool({
    name: 'get_protocol', title: 'Writer protocol', scope: 'both', readOnly: true,
    description: "The writer's standing instruction (writer.md) and its revision history.",
    schema: z.object({}),
    async run(app) {
      const p = app.protocol.read()
      return { text: p.text, sha256: p.sha256, log: app.protocol.entries().slice(0, 20) }
    },
  }),
  tool({
    name: 'get_usage', title: 'Usage', scope: 'both', readOnly: true,
    description: 'Tokens and cost per day by kind, per release, and the costliest apps.',
    schema: z.object({ days: z.number().int().min(1).max(365).optional() }),
    async run(app, { days }) {
      return summarizeUsage(app.db, days ?? 30)
    },
  }),
  tool({
    name: 'list_events', title: 'Event log', scope: 'both', readOnly: true,
    description: 'The recent event log, optionally for one subject ("<store>~<App>", an alert key).',
    schema: z.object({ subject: z.string().optional(), limit: z.number().int().min(1).max(500).optional() }),
    async run(app, q) {
      return listEvents(app.db, { subject: q.subject, limit: q.limit ?? 50 })
    },
  }),
  tool({
    name: 'run_commit', title: 'Run a commit', scope: 'both',
    description: 'Have Store Note take one store commit (by sha) through detection now, or again with rerun. A release it decides on is written and, only if publishing is armed, published.',
    schema: z.object({ origin: z.string(), sha: z.string().min(7), rerun: z.boolean().optional() }),
    async run(app, { origin, sha, rerun }) {
      if (!getOrigin(app.db, origin)) throw new Error(`no store "${origin}"`)
      return runCommit(app, origin, sha, rerun ?? false)
    },
  }),
  tool({
    name: 'regenerate_release', title: 'Regenerate a note', scope: 'both',
    description: 'Gather fresh facts and write the note of a release again, optionally with an instruction for the writer. A published release is updated on GitHub only when publishing is armed or a person publishes it.',
    schema: z.object({ id: z.number().int(), instruction: z.string().max(2000).optional() }),
    async run(app, { id, instruction }, caller) {
      return regenerate(app, id, instruction?.trim() || null, caller)
    },
  }),
  tool({
    name: 'skip_release', title: 'Skip a release', scope: 'both',
    description: 'Write no note for a release that is not published, with the reason (kept).',
    schema: z.object({ id: z.number().int(), reason: z.string().min(3).max(500) }),
    async run(app, { id, reason }, caller) {
      return skip(app, id, reason, caller)
    },
  }),
  tool({
    name: 'edit_protocol', title: 'Edit the writer protocol', scope: 'both',
    description: "Replace the body of writer.md (its frontmatter stays), with a reason kept in the history. Notes written afterwards use it. Read it first with get_protocol and send the whole new body.",
    schema: z.object({ body: z.string().min(200).max(60_000), why: z.string().min(3).max(300) }),
    async run(app, { body, why }, caller) {
      return { sha256: app.protocol.saveBody(body, caller, why).sha256 }
    },
  }),
]

export function adminTool(name: string): AdminTool | undefined {
  return ADMIN_TOOLS.find((t) => t.name === name)
}

export function jsonSchema(t: AdminTool): { properties?: Record<string, unknown> } {
  return zodToJsonSchema(t.schema, { $refStrategy: 'none' }) as { properties?: Record<string, unknown> }
}

export function asText(v: unknown): string {
  return typeof v === 'string' ? v : JSON.stringify(v, null, 1)
}
