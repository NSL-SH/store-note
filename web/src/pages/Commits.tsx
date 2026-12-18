import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ago, api, type Commit, type OriginInfo } from '../api'
import { Badge, Button, Card, Empty, ErrorNote, PageTitle, Sha, inputCls, stateTone } from '../components/ui'

/** Every commit seen, with what happened to each app it touched and why (invariant 4). */
export default function Commits() {
  const [params, setParams] = useSearchParams()
  const only = params.get('only') ?? 'apps'
  const app = params.get('app') ?? ''
  const origins = useQuery({ queryKey: ['origins'], queryFn: api.origins, refetchInterval: 15_000 })
  const commits = useQuery({ queryKey: ['commits', only, app], queryFn: () => api.commits({ only: only === 'all' ? undefined : only, app: app || undefined, limit: 200 }), refetchInterval: 15_000 })
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params)
    if (v) n.set(k, v)
    else n.delete(k)
    setParams(n, { replace: true })
  }

  return (
    <>
      <PageTitle sub="Every commit on a followed store, what it did to each app, and why it did or did not make a release.">Commits</PageTitle>
      {origins.data?.map((o) => <OriginCard key={o.id} o={o} />)}
      <RunCommit origins={origins.data?.map((o) => o.id) ?? []} />
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        {(['apps', 'releases', 'all'] as const).map((k) => (
          <Button key={k} variant={only === k ? 'primary' : 'ghost'} onClick={() => set('only', k === 'apps' ? '' : k)}>
            {k === 'apps' ? 'Touching apps' : k === 'releases' ? 'With a release' : 'All'}
          </Button>
        ))}
        <input className={`${inputCls} max-w-56`} placeholder="Filter by app" value={app} onChange={(e) => set('app', e.target.value)} />
      </div>
      {commits.error && <ErrorNote error={commits.error} />}
      {commits.data && !commits.data.length && <Empty>No commit yet. The first poll only sets the starting point; commits after it show here.</Empty>}
      <div className="space-y-2">{commits.data?.map((c) => <CommitRow key={c.id} c={c} />)}</div>
    </>
  )
}

function OriginCard({ o }: { o: OriginInfo }) {
  const qc = useQueryClient()
  const poll = useMutation({ mutationFn: () => api.poll(o.id), onSuccess: () => qc.invalidateQueries() })
  return (
    <Card
      title={
        <span>
          {o.repo}@{o.ref} <span className="text-stone-500">· {o.apps_path}/</span>
        </span>
      }
      actions={
        <Button onClick={() => poll.mutate()} disabled={poll.isPending}>
          {poll.isPending ? 'Polling…' : 'Poll now'}
        </Button>
      }
      className="mb-3"
    >
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-stone-600 dark:text-stone-400">
        <span>
          watermark <Sha sha={o.watermark_sha} />
        </span>
        <span>last poll {ago(o.last_poll_at)}</span>
        <span>last webhook {ago(o.last_hook_at)}</span>
        <span>{o.commits} commits seen</span>
        {o.waiting > 0 && <Badge tone="amber">{o.waiting} waiting</Badge>}
      </div>
      {o.last_error && <p className="mt-2 text-sm text-red-600">{o.last_error}</p>}
      {poll.data && <p className="mt-2 text-sm">{poll.data.note}</p>}
      {poll.error && <ErrorNote error={poll.error} />}
    </Card>
  )
}

function RunCommit({ origins }: { origins: string[] }) {
  const qc = useQueryClient()
  const [sha, setSha] = useState('')
  const [origin, setOrigin] = useState('')
  const run = useMutation({ mutationFn: (rerun: boolean) => api.runCommit(origin || origins[0]!, sha.trim(), rerun), onSuccess: () => qc.invalidateQueries() })
  if (!origins.length) return null
  return (
    <Card title="Run a commit" className="mb-4">
      <p className="mb-2 text-sm text-stone-600 dark:text-stone-400">Detect one commit now, whatever the watermark says: a commit from before Store Note started, or one to look at again. Releases that already exist are shown, never redone.</p>
      <div className="flex flex-wrap gap-2">
        {origins.length > 1 && (
          <select className={`${inputCls} max-w-40`} value={origin} onChange={(e) => setOrigin(e.target.value)}>
            {origins.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        )}
        <input className={`${inputCls} max-w-96 font-mono`} placeholder="commit sha" value={sha} onChange={(e) => setSha(e.target.value)} />
        <Button variant="primary" disabled={!sha.trim() || run.isPending} onClick={() => run.mutate(false)}>
          Run
        </Button>
        <Button disabled={!sha.trim() || run.isPending} onClick={() => run.mutate(true)} title="Detect it again even if it was processed">
          Re-run
        </Button>
      </div>
      {run.data && <p className="mt-2 text-sm">{run.data.note}</p>}
      {run.error && <ErrorNote error={run.error} />}
    </Card>
  )
}

function CommitRow({ c }: { c: Commit }) {
  const [open, setOpen] = useState(false)
  const title = c.message.split('\n')[0]
  return (
    <div className="rounded-lg border border-stone-200 bg-white px-4 py-3 dark:border-stone-800 dark:bg-stone-900">
      <button className="flex w-full items-start gap-3 text-left" onClick={() => setOpen(!open)}>
        <Sha sha={c.sha} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{title}</span>
          <span className="text-xs text-stone-500">
            {c.author} · {ago(c.committed_at ?? c.seen_at)} · via {c.via}
          </span>
        </span>
        {c.state !== 'done' && <Badge tone={c.state === 'error' ? 'red' : 'amber'}>{c.state === 'new' ? 'waiting' : 'error'}</Badge>}
      </button>
      {c.changes.length > 0 && (
        <ul className="mt-2 space-y-1 text-sm">
          {c.changes.map((ch) => (
            <li key={ch.id} className="flex flex-wrap items-baseline gap-2">
              <Badge tone={stateTone(ch.kind)}>{ch.kind}</Badge>
              <Link to={`/commits?app=${encodeURIComponent(ch.app)}`} className="font-medium hover:underline">
                {ch.app}
              </Link>
              {ch.new_version && (
                <span className="font-mono text-xs text-stone-500">
                  {ch.old_version ? `${ch.old_version} → ` : ''}
                  {ch.new_version}
                </span>
              )}
              {ch.release_id !== null && (
                <Link to={`/releases/${ch.release_id}`} className="text-indigo-600 hover:underline dark:text-indigo-400">
                  release #{ch.release_id}
                </Link>
              )}
              <span className="w-full pl-1 text-xs text-stone-500">{ch.reason}</span>
            </li>
          ))}
        </ul>
      )}
      {!c.changes.length && c.reason && <p className="mt-1 text-xs text-stone-500">{c.reason}</p>}
      {open && (
        <div className="mt-2 border-t border-stone-100 pt-2 text-xs dark:border-stone-800">
          <pre className="whitespace-pre-wrap text-stone-600 dark:text-stone-400">{c.message}</pre>
          {c.files && <p className="mt-1 text-stone-500">{c.files.length} file(s): {c.files.slice(0, 12).join(', ')}{c.files.length > 12 ? ', …' : ''}</p>}
          {c.state === 'new' && c.reason && <p className="mt-1 text-amber-700">{c.reason}</p>}
        </div>
      )}
    </div>
  )
}
