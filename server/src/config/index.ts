import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import YAML from 'yaml'
import { z } from 'zod/v3'
import type { Env } from '../env.js'

/**
 * `config.yaml` on the volume is what runs (architecture §9). Seeded from env on first boot, read
 * at boot, and changed by Settings through `update`/`setOrigins`, which apply the change to the
 * live object *and* write it back into the file with comments kept (Lamplighter's ConfigStore).
 */

export const originSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'lowercase letters, digits and dashes'),
  repo: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'owner/name'),
  ref: z.string().min(1).default('main'),
  apps_path: z.string().min(1).default('Apps'),
})
export type Origin = z.infer<typeof originSchema>

export const intakeSchema = z.object({
  poll_min: z.number().int().min(1).max(1440).default(10),
  events_keep_days: z.number().int().min(1).max(3650).default(90),
})

export const gatherSchema = z.object({
  own_registries: z.array(z.string()).default(['ghcr.io/yundera', 'ghcr.io/worph', 'ghcr.io/nsl-sh', 'ipcr-metastar.nsl.sh']),
  upstream_chars: z.number().int().min(1000).max(200_000).default(40_000),
})

export const inferenceSchema = z.object({
  driver: z.enum(['claude-code', 'fake']).default('claude-code'),
  url: z.string().default('http://beacon-backend:9300/mcp'),
  tool: z.string().default('claude-code__query_claude'),
  via: z.enum(['beacon', 'direct']).default('beacon'),
  workdir: z.string().default(''),
})

export const writerSchema = z.object({
  timeout_s: z.number().int().min(60).max(7200).default(600),
  concurrency: z.number().int().min(1).max(8).default(1),
  max_attempts: z.number().int().min(1).max(10).default(3),
  tick_s: z.number().int().min(5).max(600).default(15),
})

export const checkSchema = z.object({
  min_chars: z.number().int().min(0).max(10_000).default(200),
  max_chars: z.number().int().min(1000).max(125_000).default(20_000),
})

export const publishSchema = z.object({
  armed: z.boolean().default(false),
  make_latest: z.enum(['true', 'false', 'legacy']).default('false'),
})

export const weeklySchema = z.object({
  enabled: z.boolean().default(false),
  url: z.string().regex(/^(https?:\/\/[^\s/?#@]+(\/[^\s?#]*)?)?$/, 'the address of the Ghost site, e.g. https://blog.example.com').default(''),
  day: z.number().int().min(0).max(6).default(1),
  hour: z.number().int().min(0).max(23).default(9),
  mode: z.enum(['draft', 'publish']).default('draft'),
  tag: z.string().trim().min(1).max(100).regex(/^[^#]/, 'a public tag does not start with #').default('App store updates'),
})

export const adminMcpSchema = z.object({
  enabled: z.boolean().default(true),
  read_only: z.boolean().default(false),
})

export const configSchema = z.object({
  callback_url: z.string().default('http://store-note-backend:8080'),
  origins: z.array(originSchema).default([]),
  intake: intakeSchema.default({}),
  gather: gatherSchema.default({}),
  inference: inferenceSchema.default({}),
  writer: writerSchema.default({}),
  check: checkSchema.default({}),
  publish: publishSchema.default({}),
  weekly: weeklySchema.default({}),
  admin_mcp: adminMcpSchema.default({}),
})
export type Config = z.infer<typeof configSchema>

/** `id=owner/repo@ref:apps_path`, comma separated (STORE_NOTE_ORIGINS). */
export function parseOriginsSeed(seed: string | undefined): Origin[] {
  if (!seed) return [{ id: 'yundera', repo: 'Yundera/AppStore', ref: 'main', apps_path: 'Apps' }]
  return seed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = /^([^=]+)=([^@:]+)(?:@([^:]+))?(?::(.+))?$/.exec(s)
      if (!m) throw new Error(`STORE_NOTE_ORIGINS: cannot read "${s}" (expected id=owner/repo@ref:apps_path)`)
      return originSchema.parse({ id: m[1], repo: m[2], ref: m[3] ?? 'main', apps_path: m[4] ?? 'Apps' })
    })
}

const TEMPLATE = `# Store Note configuration (architecture §9). Read at boot; Settings writes changes back here.

# Where the agent reaches Store Note's session tools: the backend on the shared network, never
# through the AppShield gate.
callback_url: __CALLBACK_URL__

# The stores whose apps get release notes: one GitHub repository each, a branch, the apps folder.
origins: []

intake:
  poll_min: 10               # each store is polled this often; the push webhook makes it immediate
  events_keep_days: 90       # the operations log keeps this many days

gather:
  own_registries:            # images from here are ours: notes come from the store's own commits
    - ghcr.io/yundera
    - ghcr.io/worph
    - ghcr.io/nsl-sh
    - ipcr-metastar.nsl.sh
  upstream_chars: 40000      # budget for upstream release notes quoted to the writer, in all

inference:
  driver: __DRIVER__         # claude-code (MCP query_claude) | fake (canned notes, for tests and dev)
  url: __URL__
  tool: __TOOL__
  via: __VIA__               # beacon (aggregator \`call\` envelope) | direct
  workdir: ""                # agent cwd, empty = the backend's default

writer:
  timeout_s: 600             # one writing session
  concurrency: 1             # sessions at once; the agent is shared with Touchstone and Lamplighter
  max_attempts: 3            # answers that arrived but were unusable; infrastructure failures are free
  tick_s: 15                 # how often the queue looks for work

check:
  min_chars: 200
  max_chars: 20000

publish:
  armed: false               # a person's switch (invariant 11): off = notes wait as "ready"
  make_latest: "false"       # GitHub's Latest badge: one repository holds every app's releases

weekly:                      # one Ghost article a week from the notes published (architecture §5.9)
  enabled: false             # a person's switch (invariant 11)
  url: ""                    # the Ghost site's public address
  day: 1                     # 0 = Sunday … 6 = Saturday, in the box's time zone (TZ)
  hour: 9
  mode: draft                # draft = wait in Ghost for a person | publish
  tag: App store updates

admin_mcp:
  enabled: true
  read_only: false
`

export class ConfigStore {
  private doc: YAML.Document
  current: Config

  constructor(private readonly file: string, env: Env) {
    if (!existsSync(file)) {
      const s = env.seed
      writeFileSync(
        file,
        TEMPLATE.replace('__CALLBACK_URL__', s.callbackUrl ?? 'http://store-note-backend:8080')
          .replace('__DRIVER__', s.inferenceDriver ?? 'claude-code')
          .replace('__URL__', s.inferenceUrl ?? 'http://beacon-backend:9300/mcp')
          .replace('__TOOL__', s.inferenceTool ?? 'claude-code__query_claude')
          .replace('__VIA__', s.inferenceVia ?? 'beacon'),
      )
      const doc = YAML.parseDocument(readFileSync(file, 'utf8'))
      doc.set('origins', doc.createNode(parseOriginsSeed(s.origins)))
      writeFileSync(file, doc.toString())
    }
    this.doc = YAML.parseDocument(readFileSync(file, 'utf8'))
    this.current = configSchema.parse(this.doc.toJS() ?? {})
  }

  /** Apply `patch` at `path` (e.g. ['publish']), validate the whole result, then persist. */
  update(path: string[], patch: Record<string, unknown>): Config {
    const candidate = structuredClone(this.doc.toJS() ?? {}) as Record<string, unknown>
    let node: Record<string, unknown> = candidate
    for (const key of path.slice(0, -1)) {
      node[key] = (node[key] as Record<string, unknown>) ?? {}
      node = node[key] as Record<string, unknown>
    }
    const last = path[path.length - 1]!
    node[last] = { ...((node[last] as Record<string, unknown>) ?? {}), ...patch }
    const parsed = configSchema.parse(candidate)
    for (const [k, v] of Object.entries(patch)) this.doc.setIn([...path, k], v)
    writeFileSync(this.file, this.doc.toString())
    this.current = parsed
    return parsed
  }

  setRoot(key: 'callback_url', value: string): Config {
    const parsed = configSchema.parse({ ...((this.doc.toJS() as object) ?? {}), [key]: value })
    this.doc.set(key, value)
    writeFileSync(this.file, this.doc.toString())
    this.current = parsed
    return parsed
  }

  setOrigins(origins: Origin[]): Config {
    const ids = new Set<string>()
    for (const o of origins) {
      if (ids.has(o.id)) throw new Error(`duplicate store id "${o.id}"`)
      ids.add(o.id)
    }
    const parsed = configSchema.parse({ ...((this.doc.toJS() as object) ?? {}), origins })
    this.doc.set('origins', this.doc.createNode(parsed.origins))
    writeFileSync(this.file, this.doc.toString())
    this.current = parsed
    return parsed
  }
}
