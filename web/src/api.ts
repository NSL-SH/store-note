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
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

export function tokens(n: number | null | undefined): string {
  if (!n) return '0'
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`
  return String(n)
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
  apps: (search?: string) => request<AppRow[]>(`/api/v1/apps${qs({ search })}`),
  app: (key: string) => request<AppDetail>(`/api/v1/apps/${encodeURIComponent(key)}`),
  sources: () => request<{ text: string; resolved: (Source & { checked_at: string })[] }>('/api/v1/sources'),
  saveSources: (text: string) => request<{ ok: true; entries: number }>('/api/v1/sources', { method: 'PUT', json: { text } }),
  resolveSource: (image: string) => request<Source>('/api/v1/sources/resolve', { method: 'POST', json: { image } }),
  runCommit: (origin: string, sha: string, rerun = false) => request<{ commit_id: number; note: string }>('/api/v1/commits/run', { method: 'POST', json: { origin, sha, rerun } }),
}
