export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

export async function request<T>(url: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...rest,
    headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...(rest.headers ?? {}) },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })
  const text = await res.text()
  let body: unknown = undefined
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {
    body = text
  }
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string })?.error ?? ((typeof body === 'string' && body) || res.statusText))
  return body as T
}

/** Relative time, for lists. */
export function ago(iso: string | null | undefined): string {
  if (!iso) return '—'
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

/** Token counts at a glance: 950, 12k, 1.3M. */
export function tokens(n: number | null | undefined): string {
  if (!n) return '0'
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`
  return String(Math.round(n))
}

export function usd(n: number | null | undefined): string {
  return n ? `$${n.toFixed(n < 1 ? 3 : 2)}` : '—'
}

export interface Overview {
  version: string
  armed: boolean
  alerts: number
  needs_attention: number
  ready: number
  queued: number
}

export interface ImageChange {
  service: string
  repository: string
  registry: string
  tag_before: string | null
  tag_after: string | null
}

export interface Change {
  id: number
  app: string
  kind: string
  old_version: string | null
  new_version: string | null
  images: ImageChange[]
  reason: string
  release_id: number | null
}

export interface Commit {
  id: number
  origin: string
  sha: string
  parent: string | null
  message: string
  author: string
  committed_at: string | null
  files: string[] | null
  via: string
  state: 'new' | 'done' | 'error'
  reason: string | null
  seen_at: string
  done_at: string | null
  changes: Change[]
}

export interface OriginInfo {
  id: string
  repo: string
  ref: string
  apps_path: string
  watermark_sha: string | null
  last_poll_at: string | null
  last_hook_at: string | null
  last_error: string | null
  commits: number
  waiting: number
}

export interface AppRow {
  key: string
  origin: string
  app: string
  changes: number
  last_kind: string
  last_at: string | null
  releases: number
  last_release: { id: number; tag: string; version: string; state: string; updated_at: string } | null
}

export interface Source {
  image: string
  repo: string | null
  via: 'sources.yaml' | 'oci-label' | 'heuristic' | 'none'
  tag_pattern?: string
  detail: string
}

export interface Component {
  service: string
  image: string
  before: string | null
  after: string | null
  moved: boolean
  infra: boolean
  own: boolean
}

export interface AppDetail {
  key: string
  origin: string
  app: string
  releases: { id: number; tag: string; version: string; old_version: string | null; kind: string; state: string; reason: string | null; url: string | null; created_at: string }[]
  changes: (Omit<Change, 'app'> & { commit_id: number; sha: string; message: string; committed_at: string | null })[]
  facts: { release_id: number; created_at: string; components: Component[]; sources: Source[]; missing: string[] } | null
}

export type UsageKind = 'write' | 'repair' | 'regenerate' | 'chat'
export const USAGE_KINDS: readonly UsageKind[] = ['write', 'repair', 'regenerate', 'chat']

export interface UsageDay {
  day: string
  calls: number
  unreported: number
  in: number
  out: number
  cache_read: number
  cost_usd: number
  by_kind: Partial<Record<UsageKind, { in: number; out: number }>>
}

export interface UsageSubject {
  name: string
  calls: number
  in: number
  out: number
  cost_usd: number
}

export interface UsageSummary {
  days: UsageDay[]
  apps: UsageSubject[]
  totals: { calls: number; unreported: number; in: number; out: number; cache_read: number; cache_write: number; cost_usd: number; releases: number; per_release_usd: number | null }
  since: string | null
}

export interface Revision {
  id: number
  n: number
  body: string
  by: string
  instruction: string | null
  protocol_sha: string | null
  facts_sha: string | null
  session_id: string | null
  check: { ok: boolean; problems: string[] } | null
  warnings: string[]
  created_at: string
}

export interface SessionRow {
  id: string
  kind: string
  started_at: string
  ended_at: string | null
  outcome: string | null
  failure: string | null
  detail: string | null
  calls: number
}

export interface Release {
  id: number
  origin: string
  app: string
  version: string
  old_version: string | null
  tag: string
  commit_sha: string
  kind: 'new' | 'bump'
  state: string
  reason: string | null
  attempts: number
  next_try_at: string | null
  foreground: number
  github_id: number | null
  url: string | null
  published_at: string | null
  current_rev: number | null
  instruction: string | null
  created_at: string
  updated_at: string
  excerpt?: string | null
}

export interface ReleaseDetail extends Release {
  commit: { id: number; sha: string; message: string } | null
  revisions: Revision[]
  sessions: SessionRow[]
  usage: { session_id: string; tokens_in: number | null; tokens_out: number | null; cost_usd: number | null; turns: number | null; wall_ms: number }[]
  facts: { facts: { release: { title: string }; missing: string[] } & Record<string, unknown>; sha256: string; created_at: string; markdown: string } | null
  live: { id: string; kind: string; calls: number; last_tool: string | null; last_call_at: string | null }[]
}

export interface ProtocolInfo {
  text: string
  body: string
  head: string
  frontmatter: { required_sections: string[] }
  sha256: string
  log: { at: string; sha256: string; by: string; why: string; previous: string | null }[]
}

export interface StoreOrigin {
  id: string
  repo: string
  ref: string
  apps_path: string
}

export interface Config {
  callback_url: string
  origins: StoreOrigin[]
  intake: { poll_min: number; events_keep_days: number }
  gather: { own_registries: string[]; upstream_chars: number }
  inference: { driver: 'claude-code' | 'fake'; url: string; tool: string; via: 'beacon' | 'direct'; workdir: string }
  writer: { timeout_s: number; concurrency: number; max_attempts: number; tick_s: number }
  check: { min_chars: number; max_chars: number }
  publish: { armed: boolean; make_latest: 'true' | 'false' | 'legacy' }
  admin_mcp: { enabled: boolean; read_only: boolean }
}

export interface SettingsInfo {
  config: Config
  callback_url: string
  webhook: { path: string; secret: string | null }
  token: { set: boolean; masked: string | null }
  inference_bearer: string | null
  admin_mcp_token: string | null
}

export interface WeeklyConfig {
  enabled: boolean
  url: string
  day: number
  hour: number
  mode: 'draft' | 'publish'
  tag: string
}

export interface WeeklyInfo {
  config: WeeklyConfig
  key: { set: boolean; masked: string | null }
  time_zone: string
  next_at: string | null
  articles: { id: number; slot: string; title: string | null; state: 'pending' | 'posted' | 'draft' | 'empty'; reason: string | null; next_try_at: string | null; url: string | null; count: number }[]
}

export interface ChatMessage {
  id: number
  thread_id: string
  role: 'user' | 'assistant' | 'tool'
  content: string
  tool: string | null
  pending: string | null
  at: string
}

export interface AlertRow {
  id: number
  key: string
  title: string
  detail: string | null
  opened_at: string
  updated_at: string
  closed_at: string | null
  resolution: string | null
}

export interface EventRow {
  id: number
  at: string
  level: 'info' | 'warn' | 'error'
  code: string
  subject: string | null
  message: string
}

export interface StatusReport {
  agent: { driver: string; url: string | null; probe: { ok: boolean; detail: string; at: string } | null; live_sessions: number }
  github: { token: boolean; token_expires_at: string | null; rate: { remaining?: number; limit?: number; reset_at?: string; authenticated: boolean } }
  publish: { armed: boolean }
  stores: { id: string; repo: string; ref: string; watermark: string | null; last_poll_at: string | null; last_hook_at: string | null; last_error: string | null; poll_min: number }[]
  queue: { states: Record<string, number>; commits_waiting: number }
  attention: { id: number; app: string; version: string; tag: string; reason: string | null; updated_at: string }[]
  alerts: AlertRow[]
  recent_alerts: AlertRow[]
  events: EventRow[]
}

const qs = (o: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

export const api = {
  overview: () => request<Overview>('/api/v1/overview'),
  origins: () => request<OriginInfo[]>('/api/v1/origins'),
  poll: (id: string) => request<{ added: number; note: string }>(`/api/v1/origins/${encodeURIComponent(id)}/poll`, { method: 'POST' }),
  commits: (q: { origin?: string; app?: string; only?: string; before?: number; limit?: number }) => request<Commit[]>(`/api/v1/commits${qs(q)}`),
  commit: (id: number) => request<Commit>(`/api/v1/commits/${id}`),
  releases: (q: { state?: string; app?: string; limit?: number; before?: number } = {}) => request<Release[]>(`/api/v1/releases${qs(q)}`),
  releaseCounts: () => request<Record<string, number>>('/api/v1/releases/counts'),
  release: (id: number) => request<ReleaseDetail>(`/api/v1/releases/${id}`),
  regenerate: (id: number, instruction?: string) => request<Release>(`/api/v1/releases/${id}/regenerate`, { method: 'POST', json: { instruction } }),
  skip: (id: number, reason: string) => request<Release>(`/api/v1/releases/${id}/skip`, { method: 'POST', json: { reason } }),
  edit: (id: number, body: string) => request<{ release: Release; check: { ok: boolean; problems: string[] } }>(`/api/v1/releases/${id}/edit`, { method: 'POST', json: { body } }),
  usage: (days: number) => request<UsageSummary>(`/api/v1/usage?days=${days}`),
  protocol: () => request<ProtocolInfo>('/api/v1/protocol'),
  protocolRevision: (sha: string) => request<{ text: string }>(`/api/v1/protocol/revisions/${sha}`),
  saveProtocol: (body: string, why: string) => request<{ sha256: string }>('/api/v1/protocol', { method: 'PUT', json: { body, why } }),
  restoreProtocol: (sha256: string) => request<{ sha256: string }>('/api/v1/protocol/restore', { method: 'POST', json: { sha256 } }),
  settings: () => request<SettingsInfo>('/api/v1/settings'),
  tokenCheck: () => request<{ set: boolean; login?: string | null; error?: string; stores?: { id: string; repo: string; can_push: boolean; error?: string }[] }>('/api/v1/settings/token/check'),
  setToken: (token: string) => request<{ set: boolean }>('/api/v1/settings/token', { method: 'PUT', json: { token } }),
  webhookSecret: () => request<{ secret: string }>('/api/v1/settings/webhook-secret'),
  rotateWebhookSecret: () => request<{ secret: string }>('/api/v1/settings/webhook-secret/rotate', { method: 'POST' }),
  setBearer: (bearer: string) => request<{ set: boolean }>('/api/v1/settings/inference-bearer', { method: 'PUT', json: { bearer } }),
  probe: () => request<{ ok: boolean; detail: string }>('/api/v1/settings/probe', { method: 'POST' }),
  setArmed: (armed: boolean) => request<{ armed: boolean; held: number }>('/api/v1/settings/armed', { method: 'PUT', json: { armed } }),
  patchSettings: (section: string, patch: Record<string, unknown>) => request<Config>(`/api/v1/settings/${section}`, { method: 'PATCH', json: patch }),
  setCallbackUrl: (url: string) => request<Config>('/api/v1/settings/callback-url', { method: 'PUT', json: { url } }),
  setOrigins: (origins: StoreOrigin[]) => request<Config>('/api/v1/settings/origins', { method: 'PUT', json: origins }),
  publish: (id: number) => request<{ ok: boolean; error?: string; release: Release }>(`/api/v1/releases/${id}/publish`, { method: 'POST' }),
  publishAll: () => request<{ published: number; failed: { tag: string; error: string }[] }>('/api/v1/releases/publish-all', { method: 'POST' }),
  unpublish: (id: number, confirm: string) => request<Release>(`/api/v1/releases/${id}/unpublish`, { method: 'POST', json: { confirm } }),
  weekly: () => request<WeeklyInfo>('/api/v1/weekly'),
  weeklyPreview: () => request<{ count: number; title: string | null; excerpt: string | null; markdown: string | null }>('/api/v1/weekly/preview'),
  saveWeekly: (patch: Partial<WeeklyConfig>) => request<{ key_removed: boolean }>('/api/v1/weekly', { method: 'PUT', json: patch }),
  setGhostKey: (key: string) => request<{ set: boolean }>('/api/v1/weekly/key', { method: 'PUT', json: { key } }),
  checkGhost: () => request<{ title: string }>('/api/v1/weekly/check'),
  weeklyDraft: () => request<{ url: string }>('/api/v1/weekly/draft', { method: 'POST' }),
  chat: () => request<{ messages: ChatMessage[] }>('/api/v1/chat'),
  sendChat: (text: string) => request<{ messages: ChatMessage[] }>('/api/v1/chat', { method: 'POST', json: { text } }),
  confirmChat: (id: number, word: string) => request<{ messages: ChatMessage[] }>('/api/v1/chat/confirm', { method: 'POST', json: { id, word } }),
  newChat: () => request('/api/v1/chat', { method: 'DELETE' }),
  status: () => request<StatusReport>('/api/v1/status'),
  probeNow: () => request<{ ok: boolean; detail: string; at: string }>('/api/v1/status/probe', { method: 'POST' }),
  pollNow: (origin: string) => request<unknown>(`/api/v1/origins/${encodeURIComponent(origin)}/poll`, { method: 'POST' }),
  mcpToken: () => request<{ token: string | null }>('/api/v1/settings/mcp-token'),
  rotateMcpToken: () => request<{ token: string }>('/api/v1/settings/mcp-token/rotate', { method: 'POST' }),
  apps: (search?: string) => request<AppRow[]>(`/api/v1/apps${qs({ search })}`),
  app: (key: string) => request<AppDetail>(`/api/v1/apps/${encodeURIComponent(key)}`),
  sources: () => request<{ text: string; resolved: (Source & { checked_at: string })[] }>('/api/v1/sources'),
  saveSources: (text: string) => request<{ ok: true; entries: number }>('/api/v1/sources', { method: 'PUT', json: { text } }),
  resolveSource: (image: string) => request<Source>('/api/v1/sources/resolve', { method: 'POST', json: { image } }),
  runCommit: (origin: string, sha: string, rerun = false) => request<{ commit_id: number; note: string }>('/api/v1/commits/run', { method: 'POST', json: { origin, sha, rerun } }),
}
