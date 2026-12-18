import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ago, api, type Source } from '../api'
import { Badge, Button, Card, Empty, ErrorNote, PageTitle, Sha, inputCls, stateTone } from '../components/ui'

const viaTone = (v: Source['via']) => (v === 'none' ? 'red' : v === 'heuristic' ? 'amber' : v === 'sources.yaml' ? 'blue' : 'green')

export default function Apps() {
  const { key } = useParams()
  return key ? <AppPage appKey={key} /> : <AppList />
}

function AppList() {
  const [search, setSearch] = useState('')
  const [tab, setTab] = useState<'apps' | 'sources'>('apps')
  const apps = useQuery({ queryKey: ['apps', search], queryFn: () => api.apps(search || undefined) })
  return (
    <>
      <PageTitle sub="Apps Store Note has seen change, their releases, and where their changes are read from.">Apps</PageTitle>
      <div className="mb-3 flex gap-2">
        <Button variant={tab === 'apps' ? 'primary' : 'ghost'} onClick={() => setTab('apps')}>
          Apps
        </Button>
        <Button variant={tab === 'sources' ? 'primary' : 'ghost'} onClick={() => setTab('sources')}>
          Sources
        </Button>
      </div>
      {tab === 'sources' ? (
        <Sources />
      ) : (
        <>
          <input className={`${inputCls} mb-3 max-w-72`} placeholder="Search apps" value={search} onChange={(e) => setSearch(e.target.value)} />
          {apps.error && <ErrorNote error={apps.error} />}
          {apps.data && !apps.data.length && <Empty>No app has changed since Store Note started.</Empty>}
          <div className="overflow-hidden rounded-lg border border-stone-200 dark:border-stone-800">
            <table className="w-full text-sm">
              <tbody>
                {apps.data?.map((a) => (
                  <tr key={a.key} className="border-b border-stone-100 last:border-0 dark:border-stone-800">
                    <td className="px-3 py-2">
                      <Link className="font-medium hover:underline" to={`/apps/${encodeURIComponent(a.key)}`}>
                        {a.app}
                      </Link>
                      <span className="ml-2 text-xs text-stone-500">{a.origin}</span>
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={stateTone(a.last_kind)}>{a.last_kind}</Badge>
                    </td>
                    <td className="px-3 py-2">
                      {a.last_release ? (
                        <Link to={`/releases/${a.last_release.id}`} className="font-mono text-xs hover:underline">
                          {a.last_release.tag} <Badge tone={stateTone(a.last_release.state)}>{a.last_release.state}</Badge>
                        </Link>
                      ) : (
                        <span className="text-xs text-stone-500">no release</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right text-xs text-stone-500">
                      {a.changes} change(s) · {ago(a.last_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  )
}

function AppPage({ appKey }: { appKey: string }) {
  const d = useQuery({ queryKey: ['app', appKey], queryFn: () => api.app(appKey) })
  if (d.error) return <ErrorNote error={d.error} />
  if (!d.data) return null
  const a = d.data
  return (
    <>
      <PageTitle sub={<Link to="/apps" className="hover:underline">← Apps</Link>}>
        {a.app} <span className="text-base font-normal text-stone-500">{a.origin}</span>
      </PageTitle>
      <Card title="Releases" className="mb-4">
        {!a.releases.length && <Empty>No release yet.</Empty>}
        <ul className="space-y-1 text-sm">
          {a.releases.map((r) => (
            <li key={r.id} className="flex items-baseline gap-2">
              <Link to={`/releases/${r.id}`} className="font-mono hover:underline">
                {r.tag}
              </Link>
              <Badge tone={stateTone(r.state)}>{r.state}</Badge>
              <span className="text-xs text-stone-500">{r.reason ?? ''}</span>
            </li>
          ))}
        </ul>
      </Card>
      {a.facts && (
        <Card title={`Components and sources (facts of release #${a.facts.release_id}, ${ago(a.facts.created_at)})`} className="mb-4">
          <table className="mb-3 w-full text-sm">
            <tbody>
              {a.facts.components.map((c) => (
                <tr key={c.service} className={c.moved ? '' : 'text-stone-400'}>
                  <td className="py-0.5 pr-3">{c.service}</td>
                  <td className="py-0.5 pr-3 font-mono text-xs">{c.image}</td>
                  <td className="py-0.5 pr-3 font-mono text-xs">
                    {c.before ?? '∅'} → {c.after ?? '∅'}
                  </td>
                  <td className="py-0.5">
                    {c.infra && <Badge>infra</Badge>} {c.own && <Badge tone="violet">own</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <SourceList sources={a.facts.sources} />
          {a.facts.missing.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-xs text-amber-700 dark:text-amber-400">
              {a.facts.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
        </Card>
      )}
      <Card title="Changes">
        <ul className="space-y-2 text-sm">
          {a.changes.map((c) => (
            <li key={c.id}>
              <div className="flex flex-wrap items-baseline gap-2">
                <Badge tone={stateTone(c.kind)}>{c.kind}</Badge>
                <Link to={`/commits?app=${encodeURIComponent(a.app)}`}>
                  <Sha sha={c.sha} />
                </Link>
                <span className="truncate">{c.message.split('\n')[0]}</span>
                <span className="text-xs text-stone-500">{ago(c.committed_at)}</span>
              </div>
              <div className="pl-1 text-xs text-stone-500">{c.reason}</div>
            </li>
          ))}
        </ul>
      </Card>
    </>
  )
}

function SourceList({ sources }: { sources: Source[] }) {
  return (
    <ul className="space-y-1 text-sm">
      {sources.map((s) => (
        <li key={s.image} className="flex flex-wrap items-baseline gap-2">
          <span className="font-mono text-xs">{s.image}</span>→
          {s.repo ? (
            <a className="hover:underline" href={`https://github.com/${s.repo}`} target="_blank" rel="noreferrer">
              {s.repo}
            </a>
          ) : (
            <span className="text-stone-500">no source</span>
          )}
          <Badge tone={viaTone(s.via)}>{s.via}</Badge>
          <span className="w-full pl-1 text-xs text-stone-500">{s.detail}</span>
        </li>
      ))}
    </ul>
  )
}

function Sources() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['sources'], queryFn: api.sources })
  const [text, setText] = useState<string | null>(null)
  const [image, setImage] = useState('')
  useEffect(() => {
    if (q.data && text === null) setText(q.data.text)
  }, [q.data, text])
  const save = useMutation({ mutationFn: () => api.saveSources(text ?? ''), onSuccess: () => qc.invalidateQueries({ queryKey: ['sources'] }) })
  const probe = useMutation({ mutationFn: () => api.resolveSource(image.trim()) })
  return (
    <>
      <Card
        title="sources.yaml"
        actions={
          <Button variant="primary" disabled={save.isPending || text === q.data?.text} onClick={() => save.mutate()}>
            Save
          </Button>
        }
        className="mb-4"
      >
        <p className="mb-2 text-sm text-stone-600 dark:text-stone-400">
          Pins an image to the GitHub repository whose releases describe it. An entry wins over the image's source label and the guesses; it applies from the next gather.
        </p>
        <textarea className={`${inputCls} h-80 font-mono text-xs`} spellCheck={false} value={text ?? ''} onChange={(e) => setText(e.target.value)} />
        {save.data && <p className="mt-2 text-sm text-green-700">Saved: {save.data.entries} entries.</p>}
        {save.error && <ErrorNote error={save.error} />}
      </Card>
      <Card title="Check an image" className="mb-4">
        <div className="flex gap-2">
          <input className={`${inputCls} max-w-md font-mono`} placeholder="lscr.io/linuxserver/gimp:3.0.4" value={image} onChange={(e) => setImage(e.target.value)} />
          <Button disabled={!image.trim() || probe.isPending} onClick={() => probe.mutate()}>
            {probe.isPending ? 'Resolving…' : 'Resolve'}
          </Button>
        </div>
        {probe.data && (
          <div className="mt-3">
            <SourceList sources={[probe.data]} />
          </div>
        )}
        {probe.error && <ErrorNote error={probe.error} />}
      </Card>
      <Card title={`Resolved recently (${q.data?.resolved.length ?? 0})`}>
        <SourceList sources={q.data?.resolved ?? []} />
      </Card>
    </>
  )
}
