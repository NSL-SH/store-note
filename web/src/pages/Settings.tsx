import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { api, type Config, type StoreOrigin } from '../api'
import { Badge, Button, Card, ErrorNote, Field, PageTitle, inputCls } from '../components/ui'

export default function Settings() {
  const s = useQuery({ queryKey: ['settings'], queryFn: api.settings })
  if (s.error) return <ErrorNote error={s.error} />
  if (!s.data) return null
  const c = s.data.config
  return (
    <>
      <PageTitle sub="Only a person changes these, here: the chat and the admin MCP cannot arm publishing, touch the token or unpublish.">Settings</PageTitle>
      <div className="grid gap-4 xl:grid-cols-2">
        <Publishing armed={c.publish.armed} makeLatest={c.publish.make_latest} />
        <Token info={s.data.token} />
        <Webhook masked={s.data.webhook.secret} />
        <Stores origins={c.origins} />
        <Agent c={c} bearer={s.data.inference_bearer} />
        <Limits c={c} />
        <AdminMcp c={c} masked={s.data.admin_mcp_token} />
      </div>
    </>
  )
}

function useSave<T, R = unknown>(fn: (v: T) => Promise<R>) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries() })
}

function Saved({ m, children }: { m: { isSuccess: boolean; error: unknown }; children?: ReactNode }) {
  return (
    <>
      {m.isSuccess && <span className="text-sm text-green-700">{children ?? 'Saved.'}</span>}
      {m.error ? <ErrorNote error={m.error} /> : null}
    </>
  )
}

function Publishing({ armed, makeLatest }: { armed: boolean; makeLatest: string }) {
  const arm = useSave((v: boolean) => api.setArmed(v))
  const latest = useSave((v: string) => api.patchSettings('publish', { make_latest: v }))
  const all = useSave(() => api.publishAll())
  const [sure, setSure] = useState(false)
  return (
    <Card title={<span>Publishing {armed ? <Badge tone="green">armed</Badge> : <Badge tone="amber">disarmed</Badge>}</span>}>
      <p className="mb-3 text-sm text-stone-600 dark:text-stone-400">
        Armed, a note that passes its check is published on GitHub as soon as it is ready. Disarmed, it waits as <i>ready</i> for Publish. Arming publishes only what becomes ready afterwards: what is ready now keeps waiting.
      </p>
      {armed ? (
        <Button onClick={() => arm.mutate(false)}>Disarm</Button>
      ) : sure ? (
        <span className="flex gap-2">
          <Button variant="primary" onClick={() => arm.mutate(true)}>
            Arm publishing
          </Button>
          <Button variant="ghost" onClick={() => setSure(false)}>
            Cancel
          </Button>
        </span>
      ) : (
        <Button onClick={() => setSure(true)}>Arm…</Button>
      )}
      {arm.data && arm.data.held > 0 && <p className="mt-2 text-sm">{arm.data.held} release(s) ready before arming wait for Publish.</p>}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Field label="Mark as latest release" hint="GitHub's make_latest for each release (§11 Q3): many apps share one repository, so 'false' is the default.">
          <select className={`${inputCls} max-w-40`} value={makeLatest} onChange={(e) => latest.mutate(e.target.value)}>
            <option value="false">false</option>
            <option value="true">true</option>
            <option value="legacy">legacy</option>
          </select>
        </Field>
      </div>
      <div className="mt-4 flex items-center gap-2">
        <Button onClick={() => all.mutate(undefined)} disabled={all.isPending}>
          Publish all ready
        </Button>
        {all.data ? <span className="text-sm">{all.data.published} published{all.data.failed.length ? `, ${all.data.failed.length} failed` : ''}.</span> : null}
        {all.error ? <ErrorNote error={all.error} /> : null}
      </div>
    </Card>
  )
}

function Token({ info }: { info: { set: boolean; masked: string | null } }) {
  const [token, setToken] = useState('')
  const save = useSave((v: string) => api.setToken(v))
  const check = useMutation({ mutationFn: api.tokenCheck })
  return (
    <Card title="GitHub token">
      <p className="mb-2 text-sm text-stone-600 dark:text-stone-400">
        Reads the stores and upstream releases, and publishes releases. A fine-grained token with <b>Contents: write</b> on each store repository is enough. It is kept on the volume and never shown again.
      </p>
      <p className="mb-2 text-sm">Current: {info.set ? <span className="font-mono">{info.masked}</span> : <Badge tone="red">none</Badge>}</p>
      <div className="flex gap-2">
        <input type="password" autoComplete="off" className={`${inputCls} max-w-md font-mono`} placeholder="github_pat_…" value={token} onChange={(e) => setToken(e.target.value)} />
        <Button variant="primary" disabled={!token.trim()} onClick={() => save.mutate(token.trim(), { onSuccess: () => setToken('') })}>
          Save
        </Button>
        <Button onClick={() => check.mutate()} disabled={!info.set || check.isPending}>
          Check
        </Button>
      </div>
      <Saved m={save} />
      {check.data && (
        <div className="mt-2 text-sm">
          {check.data.error ? (
            <span className="text-red-700">{check.data.error}</span>
          ) : (
            <>
              <div>Signed in as {check.data.login ?? '?'}</div>
              {check.data.stores?.map((s) => (
                <div key={s.id}>
                  {s.repo}: {s.can_push ? <Badge tone="green">can publish</Badge> : <Badge tone="red">cannot publish</Badge>} {s.error}
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </Card>
  )
}

function Webhook({ masked }: { masked: string | null }) {
  // This page is served at the app's public address (through the gate), which is where GitHub
  // must deliver: the gate lets /hooks through without a login. The callback URL is internal.
  const url = `${window.location.origin}/hooks/github`
  const [secret, setSecret] = useState<string | null>(null)
  const reveal = useMutation({ mutationFn: api.webhookSecret, onSuccess: (d) => setSecret(d.secret) })
  const rotate = useMutation({ mutationFn: api.rotateWebhookSecret, onSuccess: (d) => setSecret(d.secret) })
  return (
    <Card title="Push webhook">
      <p className="mb-2 text-sm text-stone-600 dark:text-stone-400">
        On each store repository: Settings › Webhooks › Add webhook, content type <code>application/json</code>, the secret below, event <b>push</b>. Without it, Store Note still polls.
      </p>
      <dl className="grid grid-cols-[5rem_1fr] gap-y-1 text-sm">
        <dt className="text-stone-500">URL</dt>
        <dd className="font-mono break-all">{url}</dd>
        <dt className="text-stone-500">Secret</dt>
        <dd className="font-mono break-all">{secret ?? masked}</dd>
      </dl>
      <div className="mt-2 flex gap-2">
        <Button onClick={() => reveal.mutate()}>Reveal</Button>
        <Button variant="ghost" onClick={() => rotate.mutate()}>
          Rotate
        </Button>
      </div>
    </Card>
  )
}

function Stores({ origins }: { origins: StoreOrigin[] }) {
  const [rows, setRows] = useState(origins)
  useEffect(() => setRows(origins), [origins])
  const save = useSave((v: StoreOrigin[]) => api.setOrigins(v))
  const set = (i: number, k: keyof StoreOrigin, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)))
  return (
    <Card title="Stores">
      <p className="mb-2 text-sm text-stone-600 dark:text-stone-400">The app stores Store Note follows. A new store, or a store moved to another repository or branch, starts fresh from its head.</p>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="flex flex-wrap gap-2">
            <input className={`${inputCls} w-28`} value={r.id} placeholder="id" onChange={(e) => set(i, 'id', e.target.value)} />
            <input className={`${inputCls} w-56`} value={r.repo} placeholder="owner/name" onChange={(e) => set(i, 'repo', e.target.value)} />
            <input className={`${inputCls} w-24`} value={r.ref} placeholder="main" onChange={(e) => set(i, 'ref', e.target.value)} />
            <input className={`${inputCls} w-24`} value={r.apps_path} placeholder="Apps" onChange={(e) => set(i, 'apps_path', e.target.value)} />
            <Button variant="ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              Remove
            </Button>
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-2">
        <Button variant="ghost" onClick={() => setRows([...rows, { id: '', repo: '', ref: 'main', apps_path: 'Apps' }])}>
          Add a store
        </Button>
        <Button variant="primary" onClick={() => save.mutate(rows)}>
          Save stores
        </Button>
        <Saved m={save} />
      </div>
    </Card>
  )
}

function Agent({ c, bearer }: { c: Config; bearer: string | null }) {
  const [inf, setInf] = useState(c.inference)
  const [cb, setCb] = useState(c.callback_url)
  const [b, setB] = useState('')
  useEffect(() => setInf(c.inference), [c.inference])
  const save = useSave(async () => {
    await api.patchSettings('inference', inf)
    if (cb !== c.callback_url) await api.setCallbackUrl(cb)
    if (b.trim()) await api.setBearer(b.trim())
  })
  const probe = useMutation({ mutationFn: api.probe })
  return (
    <Card title="Writer agent">
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Driver">
          <select className={inputCls} value={inf.driver} onChange={(e) => setInf({ ...inf, driver: e.target.value as Config['inference']['driver'] })}>
            <option value="claude-code">claude-code</option>
            <option value="fake">fake (placeholder notes)</option>
          </select>
        </Field>
        <Field label="Reached">
          <select className={inputCls} value={inf.via} onChange={(e) => setInf({ ...inf, via: e.target.value as Config['inference']['via'] })}>
            <option value="beacon">through Beacon</option>
            <option value="direct">directly</option>
          </select>
        </Field>
        <Field label="MCP URL">
          <input className={inputCls} value={inf.url} onChange={(e) => setInf({ ...inf, url: e.target.value })} />
        </Field>
        <Field label="Tool">
          <input className={inputCls} value={inf.tool} onChange={(e) => setInf({ ...inf, tool: e.target.value })} />
        </Field>
        <Field label="Bearer" hint={bearer ? `set (${bearer}); leave empty to keep` : 'none'}>
          <input type="password" autoComplete="off" className={inputCls} value={b} onChange={(e) => setB(e.target.value)} />
        </Field>
        <Field label="Callback URL" hint="Where the agent reaches Store Note's tools; also the webhook's base.">
          <input className={inputCls} value={cb} onChange={(e) => setCb(e.target.value)} />
        </Field>
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Button variant="primary" onClick={() => save.mutate(undefined)}>
          Save
        </Button>
        <Button onClick={() => probe.mutate()} disabled={probe.isPending}>
          Probe
        </Button>
        <Saved m={save} />
        {probe.data && <Badge tone={probe.data.ok ? 'green' : 'red'}>{probe.data.detail}</Badge>}
      </div>
    </Card>
  )
}

function Limits({ c }: { c: Config }) {
  const [w, setW] = useState(c.writer)
  const [k, setK] = useState(c.check)
  const [poll, setPoll] = useState(c.intake.poll_min)
  const [regs, setRegs] = useState(c.gather.own_registries.join('\n'))
  const save = useSave(async () => {
    await api.patchSettings('writer', { timeout_s: w.timeout_s, concurrency: w.concurrency, max_attempts: w.max_attempts })
    await api.patchSettings('check', k)
    await api.patchSettings('intake', { poll_min: poll })
    await api.patchSettings('gather', { own_registries: regs.split('\n').map((x) => x.trim()).filter(Boolean) })
  })
  const num = (v: string) => Number(v) || 0
  return (
    <Card title="Limits">
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label="Session timeout (s)">
          <input type="number" className={inputCls} value={w.timeout_s} onChange={(e) => setW({ ...w, timeout_s: num(e.target.value) })} />
        </Field>
        <Field label="Sessions at once" hint="the agent is shared with Touchstone and Lamplighter">
          <input type="number" className={inputCls} value={w.concurrency} onChange={(e) => setW({ ...w, concurrency: num(e.target.value) })} />
        </Field>
        <Field label="Attempts">
          <input type="number" className={inputCls} value={w.max_attempts} onChange={(e) => setW({ ...w, max_attempts: num(e.target.value) })} />
        </Field>
        <Field label="Note min chars">
          <input type="number" className={inputCls} value={k.min_chars} onChange={(e) => setK({ ...k, min_chars: num(e.target.value) })} />
        </Field>
        <Field label="Note max chars">
          <input type="number" className={inputCls} value={k.max_chars} onChange={(e) => setK({ ...k, max_chars: num(e.target.value) })} />
        </Field>
        <Field label="Poll every (min)">
          <input type="number" className={inputCls} value={poll} onChange={(e) => setPoll(num(e.target.value))} />
        </Field>
      </div>
      <Field label="Our own registries" hint="Images from these prefixes are ours: their notes come from the store's commit messages. One per line.">
        <textarea className={`${inputCls} h-24 font-mono text-xs`} value={regs} onChange={(e) => setRegs(e.target.value)} />
      </Field>
      <div className="mt-2 flex items-center gap-2">
        <Button variant="primary" onClick={() => save.mutate(undefined)}>
          Save
        </Button>
        <Saved m={save} />
      </div>
    </Card>
  )
}

function AdminMcp({ c, masked }: { c: Config; masked: string | null }) {
  const [token, setToken] = useState<string | null>(null)
  const reveal = useMutation({ mutationFn: api.mcpToken, onSuccess: (d) => setToken(d.token) })
  const rotate = useMutation({ mutationFn: api.rotateMcpToken, onSuccess: (d) => setToken(d.token) })
  const save = useSave((v: Record<string, unknown>) => api.patchSettings('admin_mcp', v))
  return (
    <Card title="Admin MCP">
      <p className="mb-2 text-sm text-stone-600 dark:text-stone-400">
        The admin tools at <code>/mcp/admin</code>, behind this bearer, for beaconify. They read releases and commits, run a commit, regenerate or skip a release and edit the protocol; they cannot arm, publish, unpublish or touch the token.
      </p>
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={c.admin_mcp.enabled} onChange={(e) => save.mutate({ enabled: e.target.checked })} /> enabled
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={c.admin_mcp.read_only} onChange={(e) => save.mutate({ read_only: e.target.checked })} /> read tools only
        </label>
      </div>
      <p className="mt-2 font-mono text-sm break-all">{token ?? masked ?? 'no token'}</p>
      <div className="mt-2 flex gap-2">
        <Button onClick={() => reveal.mutate()}>Reveal</Button>
        <Button variant="ghost" onClick={() => rotate.mutate()}>
          Rotate
        </Button>
      </div>
      <Saved m={save} />
    </Card>
  )
}
