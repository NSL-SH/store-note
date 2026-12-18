import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ago, api, tokens, usd, type ReleaseDetail, type Revision } from '../api'
import { Badge, Button, Card, ErrorNote, Markdown, PageTitle, Sha, inputCls, stateTone } from '../components/ui'
import { lineDiff } from '../diff'

const IN_FLIGHT = ['gathering', 'writing', 'checking']

export default function Release() {
  const id = Number(useParams().id)
  const q = useQuery({ queryKey: ['release', id], queryFn: () => api.release(id), refetchInterval: (d) => (d.state.data && (IN_FLIGHT.includes(d.state.data.state) || d.state.data.state === 'pending') ? 3000 : 15_000) })
  if (q.error) return <ErrorNote error={q.error} />
  if (!q.data) return null
  const r = q.data
  const current = r.revisions.find((v) => v.n === r.current_rev) ?? null
  return (
    <>
      <PageTitle
        sub={
          <span className="flex flex-wrap items-center gap-2">
            <Link to="/" className="hover:underline">
              ← Releases
            </Link>
            <Link to={`/apps/${encodeURIComponent(`${r.origin}~${r.app}`)}`} className="hover:underline">
              {r.app}
            </Link>
            <span className="font-mono">{r.tag}</span>
            {r.commit && (
              <Link to={`/commits?app=${encodeURIComponent(r.app)}`}>
                <Sha sha={r.commit.sha} />
              </Link>
            )}
          </span>
        }
      >
        {(r.facts?.facts.release.title as string | undefined) ?? `${r.app} v${r.version}`} <Badge tone={stateTone(r.state)}>{r.state}</Badge>
      </PageTitle>
      {r.reason && <p className="mb-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">{r.reason}</p>}
      {r.live.map((s) => (
        <p key={s.id} className="mb-3 rounded-md bg-indigo-50 px-3 py-2 text-sm text-indigo-900 dark:bg-indigo-950 dark:text-indigo-200">
          {s.kind} session running · {s.calls} tool call(s){s.last_tool ? ` · last: ${s.last_tool} ${ago(s.last_call_at)}` : ''}
        </p>
      ))}
      {IN_FLIGHT.includes(r.state) && !r.live.length && <p className="mb-3 text-sm text-stone-500">{r.state}…</p>}
      <Actions r={r} current={current} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          {current ? <Note rev={current} /> : <Card title="Note"><p className="text-sm text-stone-500">No note yet.</p></Card>}
          <Revisions revisions={r.revisions} current={r.current_rev} />
          {r.facts && <Facts f={r.facts} />}
        </div>
        <div className="space-y-4">
          <Card title="Release">
            <dl className="grid grid-cols-[7rem_1fr] gap-y-1 text-sm">
              <dt className="text-stone-500">Kind</dt>
              <dd>{r.kind === 'new' ? 'first release' : `update from v${r.old_version}`}</dd>
              <dt className="text-stone-500">Attempts</dt>
              <dd>{r.attempts}</dd>
              {r.next_try_at && (
                <>
                  <dt className="text-stone-500">Next try</dt>
                  <dd>{new Date(r.next_try_at).toLocaleTimeString()}</dd>
                </>
              )}
              {r.url && (
                <>
                  <dt className="text-stone-500">GitHub</dt>
                  <dd>
                    <a className="text-indigo-600 hover:underline" href={r.url} target="_blank" rel="noreferrer">
                      release
                    </a>
                  </dd>
                </>
              )}
              {r.instruction && (
                <>
                  <dt className="text-stone-500">Instruction</dt>
                  <dd className="text-xs">{r.instruction}</dd>
                </>
              )}
            </dl>
          </Card>
          <Sessions r={r} />
        </div>
      </div>
    </>
  )
}

function Actions({ r, current }: { r: ReleaseDetail; current: Revision | null }) {
  const qc = useQueryClient()
  const [mode, setMode] = useState<'' | 'regenerate' | 'edit' | 'skip' | 'unpublish'>('')
  const [text, setText] = useState('')
  const done = () => {
    setMode('')
    void qc.invalidateQueries()
  }
  const regen = useMutation({ mutationFn: () => api.regenerate(r.id, text.trim() || undefined), onSuccess: done })
  const skip = useMutation({ mutationFn: () => api.skip(r.id, text), onSuccess: done })
  const edit = useMutation({ mutationFn: () => api.edit(r.id, text), onSuccess: (d) => (d.check.ok ? done() : void qc.invalidateQueries()) })
  const busy = IN_FLIGHT.includes(r.state)
  const publish = useMutation({ mutationFn: () => api.publish(r.id), onSuccess: () => void qc.invalidateQueries() })
  const unpub = useMutation({ mutationFn: () => api.unpublish(r.id, text.trim()), onSuccess: done })
  if (r.state === 'already-released') return null
  const open = (m: typeof mode) => {
    setMode(mode === m ? '' : m)
    setText(m === 'edit' ? (current?.body ?? '') : '')
  }
  return (
    <div className="mb-4">
      <div className="flex flex-wrap gap-2">
        {r.state === 'ready' && current?.check?.ok !== false && (
          <Button variant="primary" disabled={publish.isPending} onClick={() => publish.mutate()}>
            {r.github_id ? 'Update on GitHub' : 'Publish'}
          </Button>
        )}
        <Button disabled={busy} onClick={() => open('regenerate')}>
          Regenerate
        </Button>
        <Button disabled={busy || !current} onClick={() => open('edit')}>
          Edit
        </Button>
        {r.state !== 'skipped' && r.state !== 'published' && !r.github_id && (
          <Button variant="ghost" disabled={busy} onClick={() => open('skip')}>
            Skip
          </Button>
        )}
        {r.github_id && (
          <Button variant="danger" disabled={busy} onClick={() => open('unpublish')}>
            Unpublish…
          </Button>
        )}
      </div>
      {publish.data && !publish.data.ok && <p className="mt-2 text-sm text-red-700">{publish.data.error}</p>}
      {publish.error ? <ErrorNote error={publish.error} /> : null}
      {mode && (
        <Card className="mt-3">
          {mode === 'regenerate' && <p className="mb-2 text-sm text-stone-600 dark:text-stone-400">Gather fresh facts and write the note again. An instruction is added to the writer's prompt and kept with the release.</p>}
          {mode === 'skip' && <p className="mb-2 text-sm text-stone-600 dark:text-stone-400">No note will be written for this version. Say why; it is kept.</p>}
          {mode === 'unpublish' && (
            <p className="mb-2 text-sm text-red-800 dark:text-red-300">
              Deletes the release <b>and its tag</b> on GitHub. The note stays here, ready and held until you publish it again. Type <code>{r.tag}</code> to confirm.
            </p>
          )}
          <textarea
            className={`${inputCls} ${mode === 'edit' ? 'h-96 font-mono text-xs' : mode === 'unpublish' ? 'h-10 font-mono' : 'h-24'}`}
            placeholder={mode === 'regenerate' ? 'Optional: e.g. "lead with the new mobile app"' : mode === 'skip' ? 'Why' : ''}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="mt-2 flex gap-2">
            <Button
              variant="primary"
              disabled={regen.isPending || skip.isPending || edit.isPending || unpub.isPending || (mode !== 'regenerate' && !text.trim()) || (mode === 'unpublish' && text.trim() !== r.tag)}
              onClick={() => (mode === 'regenerate' ? regen.mutate() : mode === 'skip' ? skip.mutate() : mode === 'unpublish' ? unpub.mutate() : edit.mutate())}
            >
              {mode === 'regenerate' ? 'Regenerate' : mode === 'skip' ? 'Skip this version' : mode === 'unpublish' ? 'Delete release and tag' : 'Save revision'}
            </Button>
            <Button variant="ghost" onClick={() => setMode('')}>
              Cancel
            </Button>
          </div>
          {edit.data && !edit.data.check.ok && (
            <ul className="mt-2 list-disc pl-5 text-sm text-red-700">
              {edit.data.check.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {[regen.error, skip.error, edit.error, unpub.error].filter(Boolean).map((e, i) => (
            <ErrorNote key={i} error={e} />
          ))}
        </Card>
      )}
    </div>
  )
}

function Note({ rev }: { rev: Revision }) {
  const [raw, setRaw] = useState(false)
  return (
    <Card
      title={`Note · revision ${rev.n} by ${rev.by}`}
      actions={
        <Button variant="ghost" onClick={() => setRaw(!raw)}>
          {raw ? 'Rendered' : 'Markdown'}
        </Button>
      }
    >
      {rev.check && !rev.check.ok && (
        <ul className="mb-3 list-disc rounded-md bg-red-50 py-2 pl-8 pr-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">
          {rev.check.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {rev.warnings.length > 0 && (
        <ul className="mb-3 list-disc rounded-md bg-amber-50 py-2 pl-8 pr-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          {rev.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {raw ? <pre className="overflow-x-auto whitespace-pre-wrap text-xs">{rev.body}</pre> : <Markdown text={rev.body} />}
    </Card>
  )
}

function Revisions({ revisions, current }: { revisions: Revision[]; current: number | null }) {
  const [pair, setPair] = useState<[number, number] | null>(null)
  if (revisions.length < 2) return null
  const a = pair && revisions.find((v) => v.n === pair[0])
  const b = pair && revisions.find((v) => v.n === pair[1])
  return (
    <Card title={`Revisions (${revisions.length})`}>
      <ul className="space-y-1 text-sm">
        {revisions.map((v, i) => (
          <li key={v.n} className="flex flex-wrap items-baseline gap-2">
            <span className="font-medium">r{v.n}</span>
            <span className="text-stone-500">{v.by}</span>
            {v.check && <Badge tone={v.check.ok ? 'green' : 'red'}>{v.check.ok ? 'check passed' : `${v.check.problems.length} problem(s)`}</Badge>}
            {v.n === current && <Badge tone="blue">current</Badge>}
            <span className="text-xs text-stone-500">{ago(v.created_at)}</span>
            {revisions[i + 1] && (
              <button className="text-xs text-indigo-600 hover:underline" onClick={() => setPair([revisions[i + 1]!.n, v.n])}>
                diff with r{revisions[i + 1]!.n}
              </button>
            )}
          </li>
        ))}
      </ul>
      {a && b && (
        <pre className="mt-3 max-h-[28rem] overflow-auto rounded-md bg-stone-50 p-2 text-xs dark:bg-stone-950">
          {lineDiff(a.body, b.body).map((l, i) => (
            <div key={i} className={l.op === '+' ? 'bg-green-100 dark:bg-green-950' : l.op === '-' ? 'bg-red-100 dark:bg-red-950' : ''}>
              {l.op} {l.text}
            </div>
          ))}
        </pre>
      )}
    </Card>
  )
}

function Facts({ f }: { f: NonNullable<ReleaseDetail['facts']> }) {
  const [open, setOpen] = useState(false)
  return (
    <Card
      title={`Facts (${ago(f.created_at)}, sha256 ${f.sha256.slice(0, 10)})`}
      actions={
        <Button variant="ghost" onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Show'}
        </Button>
      }
    >
      {f.facts.missing.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-amber-800 dark:text-amber-300">
          {f.facts.missing.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      )}
      {open && <pre className="mt-2 max-h-[40rem] overflow-auto whitespace-pre-wrap text-xs">{f.markdown}</pre>}
    </Card>
  )
}

function Sessions({ r }: { r: ReleaseDetail }) {
  if (!r.sessions.length) return null
  const use = new Map(r.usage.map((u) => [u.session_id, u]))
  return (
    <Card title="Sessions">
      <ul className="space-y-2 text-sm">
        {r.sessions.map((s) => {
          const u = use.get(s.id)
          return (
            <li key={s.id}>
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-medium">{s.kind}</span>
                <Badge tone={s.outcome === 'finished' ? 'green' : s.outcome === 'infra' ? 'amber' : s.outcome ? 'red' : 'blue'}>{s.outcome ?? 'running'}</Badge>
                <span className="text-xs text-stone-500">{ago(s.started_at)}</span>
              </div>
              <div className="text-xs text-stone-500">
                {s.calls} tool call(s)
                {u ? ` · ${tokens(u.tokens_in)} in / ${tokens(u.tokens_out)} out · ${usd(u.cost_usd)} · ${Math.round(u.wall_ms / 1000)}s` : ''}
              </div>
              {s.detail && <div className="mt-0.5 line-clamp-3 text-xs text-stone-500">{s.detail}</div>}
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
