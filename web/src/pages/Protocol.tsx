import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ago, api } from '../api'
import { Badge, Button, Card, ErrorNote, Markdown, PageTitle, inputCls } from '../components/ui'
import { lineDiff } from '../diff'

export default function Protocol() {
  const qc = useQueryClient()
  const p = useQuery({ queryKey: ['protocol'], queryFn: api.protocol })
  const [body, setBody] = useState<string | null>(null)
  const [why, setWhy] = useState('')
  const [preview, setPreview] = useState(false)
  const [view, setView] = useState<string | null>(null)
  useEffect(() => {
    if (p.data && body === null) setBody(p.data.body)
  }, [p.data, body])
  const save = useMutation({
    mutationFn: () => api.saveProtocol(body ?? '', why),
    onSuccess: () => {
      setWhy('')
      setBody(null)
      void qc.invalidateQueries({ queryKey: ['protocol'] })
    },
  })
  const restore = useMutation({
    mutationFn: (sha: string) => api.restoreProtocol(sha),
    onSuccess: () => {
      setBody(null)
      setView(null)
      void qc.invalidateQueries({ queryKey: ['protocol'] })
    },
  })
  const old = useQuery({ queryKey: ['protocol-rev', view], queryFn: () => api.protocolRevision(view!), enabled: !!view })
  if (p.error) return <ErrorNote error={p.error} />
  if (!p.data) return null
  const dirty = body !== null && body !== p.data.body
  return (
    <>
      <PageTitle sub="The writer's standing instruction: audience, tone, the template. Every save is a revision; the next note uses it.">Protocol</PageTitle>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card
          title={
            <span>
              writer.md <span className="font-mono text-xs text-stone-500">{p.data.sha256.slice(0, 12)}</span>
            </span>
          }
          actions={
            <Button variant="ghost" onClick={() => setPreview(!preview)}>
              {preview ? 'Edit' : 'Preview'}
            </Button>
          }
        >
          <p className="mb-2 text-xs text-stone-500">
            Required sections (checked in every note, set in the file's frontmatter):{' '}
            {p.data.frontmatter.required_sections.map((s) => (
              <Badge key={s}>{s}</Badge>
            ))}
          </p>
          {preview ? <Markdown text={body ?? ''} /> : <textarea className={`${inputCls} h-[36rem] font-mono text-xs`} spellCheck={false} value={body ?? ''} onChange={(e) => setBody(e.target.value)} />}
          <div className="mt-2 flex flex-wrap gap-2">
            <input className={`${inputCls} max-w-md`} placeholder="Why (kept in the history)" value={why} onChange={(e) => setWhy(e.target.value)} />
            <Button variant="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
              Save
            </Button>
            <Button variant="ghost" disabled={!dirty} onClick={() => setBody(p.data.body)}>
              Discard
            </Button>
          </div>
          {save.error && <ErrorNote error={save.error} />}
        </Card>
        <Card title="History">
          <ul className="space-y-2 text-sm">
            {p.data.log.map((e, i) => (
              <li key={`${e.sha256}-${i}`}>
                <div className="flex items-baseline gap-2">
                  <button className="font-mono text-xs text-indigo-600 hover:underline" onClick={() => setView(view === e.sha256 ? null : e.sha256)}>
                    {e.sha256.slice(0, 10)}
                  </button>
                  {e.sha256 === p.data.sha256 && <Badge tone="blue">live</Badge>}
                  <span className="text-xs text-stone-500">{ago(e.at)}</span>
                </div>
                <div className="text-xs text-stone-500">
                  {e.by}: {e.why}
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      {view && old.data && (
        <Card
          title={`Revision ${view.slice(0, 12)} against the live protocol`}
          actions={
            view !== p.data.sha256 && (
              <Button onClick={() => restore.mutate(view)} disabled={restore.isPending}>
                Restore this revision
              </Button>
            )
          }
          className="mt-4"
        >
          <pre className="max-h-[32rem] overflow-auto text-xs">
            {lineDiff(old.data.text, p.data.text).map((l, i) => (
              <div key={i} className={l.op === '+' ? 'bg-green-100 dark:bg-green-950' : l.op === '-' ? 'bg-red-100 dark:bg-red-950' : ''}>
                {l.op} {l.text}
              </div>
            ))}
          </pre>
          {restore.error && <ErrorNote error={restore.error} />}
        </Card>
      )}
    </>
  )
}
