import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, type WeeklyConfig, type WeeklyInfo } from '../api'
import { Badge, Button, Card, Empty, ErrorNote, Field, Markdown, PageTitle, inputCls, type Tone } from '../components/ui'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const STATE: Record<WeeklyInfo['articles'][number]['state'], { label: string; tone: Tone }> = {
  pending: { label: 'waiting', tone: 'amber' },
  posted: { label: 'posted', tone: 'green' },
  draft: { label: 'draft in Ghost', tone: 'blue' },
  empty: { label: 'nothing that week', tone: 'stone' },
}

function useSave<T, R>(fn: (v: T) => Promise<R>) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries() })
}

export default function Weekly() {
  const w = useQuery({ queryKey: ['weekly'], queryFn: api.weekly, refetchInterval: 15_000 })
  if (w.error) return <ErrorNote error={w.error} />
  if (!w.data) return null
  return (
    <>
      <PageTitle sub="Once a week, the release notes published on GitHub become one article on your Ghost site. A week with nothing published makes no article.">Weekly article</PageTitle>
      <div className="grid gap-4 xl:grid-cols-2">
        <Schedule w={w.data} />
        <Site w={w.data} />
        <Preview ready={w.data.key.set && !!w.data.config.url} />
        <Past w={w.data} />
      </div>
    </>
  )
}

function Schedule({ w }: { w: WeeklyInfo }) {
  const c = w.config
  const save = useSave((p: Partial<WeeklyConfig>) => api.saveWeekly(p))
  const [sure, setSure] = useState(false)
  const ready = w.key.set && !!c.url
  const start = () => save.mutate({ enabled: true }, { onSettled: () => setSure(false) })
  return (
    <Card title={<span>Schedule {c.enabled ? <Badge tone="green">on</Badge> : <Badge tone="amber">off</Badge>}</span>}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Day">
          <select className={inputCls} value={c.day} onChange={(e) => save.mutate({ day: Number(e.target.value) })}>
            {DAYS.map((d, i) => (
              <option key={d} value={i}>
                {d}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Time" hint={w.time_zone}>
          <select className={inputCls} value={c.hour} onChange={(e) => save.mutate({ hour: Number(e.target.value) })}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, '0')}:00
              </option>
            ))}
          </select>
        </Field>
        <Field label="The article is">
          <select className={inputCls} value={c.mode} onChange={(e) => save.mutate({ mode: e.target.value as WeeklyConfig['mode'] })}>
            <option value="draft">left as a draft</option>
            <option value="publish">published</option>
          </select>
        </Field>
      </div>
      <p className="my-3 text-sm text-stone-600 dark:text-stone-400">
        {c.enabled && w.next_at ? (
          <>
            Next article: <b>{new Date(w.next_at).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })}</b> (your time).
          </>
        ) : ready ? (
          'Off. The first article comes at the next chosen day and time.'
        ) : (
          'Set the Ghost address and key first.'
        )}
      </p>
      {c.enabled ? (
        <Button onClick={() => save.mutate({ enabled: false })}>Turn off</Button>
      ) : sure ? (
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-sm">Articles will be {c.mode === 'publish' ? 'published without review' : 'left as drafts for you to publish'}.</span>
          <Button variant="primary" onClick={start} disabled={save.isPending}>
            Turn on
          </Button>
          <Button variant="ghost" onClick={() => setSure(false)}>
            Cancel
          </Button>
        </span>
      ) : (
        <Button disabled={!ready} onClick={() => setSure(true)}>
          Turn on…
        </Button>
      )}
      {save.error ? <ErrorNote error={save.error} /> : null}
    </Card>
  )
}

function Site({ w }: { w: WeeklyInfo }) {
  const [url, setUrl] = useState(w.config.url)
  const [tag, setTag] = useState(w.config.tag)
  const [key, setKey] = useState('')
  const save = useSave((p: Partial<WeeklyConfig>) => api.saveWeekly(p))
  const saveKey = useSave((k: string) => api.setGhostKey(k))
  const check = useMutation({ mutationFn: api.checkGhost })
  return (
    <Card title="Ghost site">
      <div className="space-y-3">
        <Field label="Address" hint="The site's public address. Changing it removes the key, which belongs to one site.">
          <input className={inputCls} placeholder="https://blog.example.com" value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <Field label="Tag" hint="Gives the articles their own page and RSS feed on the site.">
          <input className={inputCls} value={tag} onChange={(e) => setTag(e.target.value)} />
        </Field>
        <Button disabled={(url === w.config.url && tag === w.config.tag) || save.isPending} onClick={() => save.mutate({ ...(url !== w.config.url ? { url: url.trim() } : {}), ...(tag !== w.config.tag ? { tag } : {}) })}>
          Save
        </Button>
        {save.error ? <ErrorNote error={save.error} /> : null}
        <Field label="Admin API key" hint="In Ghost: Settings → Integrations → Add custom integration, then copy its Admin API key. It is kept on the volume and never shown again.">
          <div className="flex gap-2">
            <input type="password" autoComplete="off" className={`${inputCls} font-mono`} placeholder={w.key.masked ?? 'id:secret'} value={key} onChange={(e) => setKey(e.target.value)} />
            <Button variant="primary" disabled={!key.trim() || saveKey.isPending} onClick={() => saveKey.mutate(key.trim(), { onSuccess: () => setKey('') })}>
              Save
            </Button>
            <Button disabled={!w.key.set || !w.config.url || check.isPending} onClick={() => check.mutate()}>
              Check
            </Button>
          </div>
        </Field>
        {saveKey.error ? <ErrorNote error={saveKey.error} /> : null}
        {check.data ? <p className="text-sm text-green-700 dark:text-green-400">The key works on “{check.data.title}”.</p> : null}
        {check.error ? <ErrorNote error={check.error} /> : null}
      </div>
    </Card>
  )
}

function Preview({ ready }: { ready: boolean }) {
  const p = useQuery({ queryKey: ['weekly-preview'], queryFn: api.weeklyPreview })
  const draft = useMutation({ mutationFn: api.weeklyDraft })
  return (
    <Card
      title="The last seven days, as an article"
      actions={
        <Button disabled={!ready || !p.data?.count || draft.isPending} onClick={() => draft.mutate()}>
          Send as a draft to Ghost
        </Button>
      }
    >
      {draft.data ? (
        <p className="mb-3 text-sm">
          Draft created: <a className="underline" href={draft.data.url} target="_blank" rel="noreferrer">open it in Ghost</a>.
        </p>
      ) : null}
      {draft.error ? <ErrorNote error={draft.error} /> : null}
      {p.error ? <ErrorNote error={p.error} /> : null}
      {p.data?.markdown ? (
        <div className="max-h-[36rem] overflow-y-auto">
          <h3 className="text-lg font-semibold">{p.data.title}</h3>
          <p className="mb-3 text-sm text-stone-500">{p.data.excerpt}</p>
          <Markdown text={p.data.markdown} />
        </div>
      ) : p.data ? (
        <Empty>Nothing was published in the last seven days.</Empty>
      ) : null}
    </Card>
  )
}

function Past({ w }: { w: WeeklyInfo }) {
  return (
    <Card title="Articles">
      {w.articles.length ? (
        <ul className="divide-y divide-stone-200 dark:divide-stone-800">
          {w.articles.map((a) => (
            <li key={a.id} className="py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={STATE[a.state].tone}>{STATE[a.state].label}</Badge>
                {a.url ? (
                  <a className="underline" href={a.url} target="_blank" rel="noreferrer">
                    {a.title}
                  </a>
                ) : (
                  <span>{a.title ?? new Date(a.slot).toLocaleDateString(undefined, { dateStyle: 'long' })}</span>
                )}
                {a.count ? <span className="text-stone-500">{a.count} notes</span> : null}
              </div>
              {a.reason ? <p className="mt-1 text-red-700 dark:text-red-400">{a.reason}</p> : null}
            </li>
          ))}
        </ul>
      ) : (
        <Empty>No article yet.</Empty>
      )}
    </Card>
  )
}
