import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ago, api, type StatusReport } from '../api'
import { Badge, Button, Card, ErrorNote, PageTitle, Sha, stateTone } from '../components/ui'

export default function Status() {
  const qc = useQueryClient()
  const s = useQuery({ queryKey: ['status'], queryFn: api.status, refetchInterval: 10_000 })
  const probe = useMutation({ mutationFn: api.probeNow, onSuccess: () => qc.invalidateQueries({ queryKey: ['status'] }) })
  const poll = useMutation({ mutationFn: api.pollNow, onSuccess: () => qc.invalidateQueries() })
  if (s.error) return <ErrorNote error={s.error} />
  if (!s.data) return null
  const d = s.data
  return (
    <>
      <PageTitle sub="What Store Note depends on, what it is doing, and what needs a person. Uptime Kuma watches /status/health.">Status</PageTitle>
      {d.alerts.length > 0 && (
        <Card title={`Open alerts (${d.alerts.length})`} className="mb-4 border-red-300 dark:border-red-900">
          <ul className="space-y-2 text-sm">
            {d.alerts.map((a) => (
              <li key={a.id}>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-medium">{a.title}</span>
                  <span className="font-mono text-xs text-stone-500">{a.key}</span>
                  <span className="text-xs text-stone-500">since {ago(a.opened_at)}</span>
                </div>
                {a.detail && <p className="text-xs text-stone-600 dark:text-stone-400">{a.detail}</p>}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card
          title="Writer agent"
          actions={
            <Button onClick={() => probe.mutate()} disabled={probe.isPending}>
              Probe now
            </Button>
          }
        >
          <dl className="grid grid-cols-[7rem_1fr] gap-y-1 text-sm">
            <dt className="text-stone-500">Driver</dt>
            <dd>{d.agent.driver}</dd>
            {d.agent.url && (
              <>
                <dt className="text-stone-500">URL</dt>
                <dd className="font-mono text-xs break-all">{d.agent.url}</dd>
              </>
            )}
            <dt className="text-stone-500">Probe</dt>
            <dd>{d.agent.probe ? <Badge tone={d.agent.probe.ok ? 'green' : 'red'}>{d.agent.probe.ok ? 'answers' : 'down'}</Badge> : <Badge>not yet</Badge>} {d.agent.probe && <span className="text-xs text-stone-500">{ago(d.agent.probe.at)}</span>}</dd>
            {d.agent.probe && (
              <>
                <dt className="text-stone-500">Said</dt>
                <dd className="text-xs">{d.agent.probe.detail}</dd>
              </>
            )}
            <dt className="text-stone-500">Running</dt>
            <dd>{d.agent.live_sessions} session(s)</dd>
          </dl>
        </Card>
        <Card title="GitHub">
          <dl className="grid grid-cols-[7rem_1fr] gap-y-1 text-sm">
            <dt className="text-stone-500">Token</dt>
            <dd>
              {d.github.token ? <Badge tone="green">set</Badge> : <Badge tone="red">none</Badge>}
              {d.github.token && d.github.token_expires_at && <span className="text-xs text-stone-500"> · expires {new Date(d.github.token_expires_at).toLocaleDateString()}</span>}
            </dd>
            <dt className="text-stone-500">API budget</dt>
            <dd>
              {d.github.rate.limit ? `${d.github.rate.remaining} / ${d.github.rate.limit}` : 'no call yet'}
              {d.github.rate.reset_at && <span className="text-xs text-stone-500"> · resets {new Date(d.github.rate.reset_at).toLocaleTimeString()}</span>}
            </dd>
            <dt className="text-stone-500">Publishing</dt>
            <dd>{d.publish.armed ? <Badge tone="green">armed</Badge> : <Badge tone="amber">disarmed</Badge>}</dd>
          </dl>
        </Card>
        <Card title="Stores">
          <ul className="space-y-3 text-sm">
            {d.stores.map((o) => (
              <li key={o.id}>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-medium">{o.repo}</span>
                  <span className="text-xs text-stone-500">@{o.ref}</span>
                  <Button variant="ghost" onClick={() => poll.mutate(o.id)} disabled={poll.isPending}>
                    Poll now
                  </Button>
                </div>
                <div className="text-xs text-stone-500">
                  watermark {o.watermark ? <Sha sha={o.watermark} /> : '–'} · polled {o.last_poll_at ? ago(o.last_poll_at) : 'never'} (every {o.poll_min} min) · last webhook {o.last_hook_at ? ago(o.last_hook_at) : 'never'}
                </div>
                {o.last_error && <div className="text-xs text-red-700">{o.last_error}</div>}
              </li>
            ))}
          </ul>
          {poll.error ? <ErrorNote error={poll.error} /> : null}
        </Card>
        <Queue d={d} />
      </div>
      <Card title="Event log" className="mt-4">
        <ul className="max-h-[32rem] space-y-1 overflow-y-auto text-xs">
          {d.events.map((e) => (
            <li key={e.id} className="flex gap-2">
              <span className="w-16 shrink-0 text-stone-500">{ago(e.at)}</span>
              <span className={`w-44 shrink-0 font-mono ${e.level === 'error' ? 'text-red-700' : e.level === 'warn' ? 'text-amber-700' : 'text-stone-500'}`}>{e.code}</span>
              <span className="min-w-0">
                {e.subject && <span className="text-stone-500">{e.subject}: </span>}
                {e.message}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  )
}

function Queue({ d }: { d: StatusReport }) {
  const order = ['pending', 'gathering', 'writing', 'checking', 'retry', 'needs-attention', 'ready', 'published', 'skipped', 'already-released']
  return (
    <Card title="Queue">
      <div className="mb-2 flex flex-wrap gap-2 text-sm">
        {order
          .filter((k) => d.queue.states[k])
          .map((k) => (
            <Link key={k} to={`/?state=${k}`}>
              <Badge tone={stateTone(k)}>
                {k} {d.queue.states[k]}
              </Badge>
            </Link>
          ))}
        {d.queue.commits_waiting > 0 && <Badge tone="blue">{d.queue.commits_waiting} commit(s) to detect</Badge>}
      </div>
      {d.attention.length > 0 && (
        <>
          <p className="mb-1 text-xs font-medium text-stone-500">Needs attention</p>
          <ul className="space-y-1 text-sm">
            {d.attention.map((r) => (
              <li key={r.id}>
                <Link className="text-indigo-600 hover:underline" to={`/releases/${r.id}`}>
                  {r.app} v{r.version}
                </Link>{' '}
                <span className="text-xs text-stone-500">{r.reason}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  )
}
