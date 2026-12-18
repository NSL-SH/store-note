import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { ago, api } from '../api'
import { Badge, Button, Empty, ErrorNote, PageTitle, inputCls, stateTone } from '../components/ui'

const FILTERS: [string, string][] = [
  ['', 'All'],
  ['needs-attention', 'Needs attention'],
  ['ready', 'Ready'],
  ['active', 'In progress'],
  ['published', 'Published'],
  ['skipped', 'Skipped'],
  ['already-released', 'Released elsewhere'],
]

export default function Releases() {
  const [params, setParams] = useSearchParams()
  const state = params.get('state') ?? ''
  const app = params.get('app') ?? ''
  const counts = useQuery({ queryKey: ['release-counts'], queryFn: api.releaseCounts, refetchInterval: 10_000 })
  const list = useQuery({ queryKey: ['releases', state, app], queryFn: () => api.releases({ state: state || undefined, app: app || undefined, limit: 200 }), refetchInterval: 10_000 })
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params)
    if (v) n.set(k, v)
    else n.delete(k)
    setParams(n, { replace: true })
  }
  const c = counts.data ?? {}
  const countOf = (k: string) => (k === '' ? Object.values(c).reduce((a, b) => a + b, 0) : k === 'active' ? ['pending', 'gathering', 'writing', 'checking', 'retry'].reduce((a, s) => a + (c[s] ?? 0), 0) : (c[k] ?? 0))
  return (
    <>
      <PageTitle sub="One row per app version Store Note decided deserves a release note.">Releases</PageTitle>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        {FILTERS.map(([k, label]) => (
          <Button key={k} variant={state === k ? 'primary' : 'ghost'} onClick={() => set('state', k)}>
            {label} <span className="ml-1 text-xs opacity-70">{countOf(k)}</span>
          </Button>
        ))}
        <input className={`${inputCls} max-w-56`} placeholder="Filter by app" value={app} onChange={(e) => set('app', e.target.value)} />
      </div>
      {list.error && <ErrorNote error={list.error} />}
      {list.data && !list.data.length && <Empty>No release here yet. A new app or a version bump on a followed store makes one.</Empty>}
      <div className="space-y-2">
        {list.data?.map((r) => (
          <Link key={r.id} to={`/releases/${r.id}`} className="block rounded-lg border border-stone-200 bg-white px-4 py-3 hover:border-indigo-300 dark:border-stone-800 dark:bg-stone-900 dark:hover:border-indigo-700">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="font-medium">{r.app}</span>
              <span className="font-mono text-xs text-stone-500">
                {r.old_version ? `${r.old_version} → ` : ''}
                {r.version}
              </span>
              <Badge tone={stateTone(r.kind)}>{r.kind}</Badge>
              <Badge tone={stateTone(r.state)}>{r.state}</Badge>
              {r.foreground ? <Badge tone="blue">asked</Badge> : null}
              <span className="ml-auto text-xs text-stone-500">{ago(r.updated_at)}</span>
            </div>
            {r.reason && <p className="mt-1 text-xs text-stone-500">{r.reason}</p>}
            {r.excerpt && <p className="mt-1 line-clamp-2 text-sm text-stone-600 dark:text-stone-400">{r.excerpt.replace(/[#*|`>]/g, '').replace(/\s+/g, ' ').slice(0, 240)}</p>}
          </Link>
        ))}
      </div>
    </>
  )
}
