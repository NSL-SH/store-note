import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { renderMarkdown } from '../markdown'

export type Tone = 'stone' | 'amber' | 'red' | 'green' | 'blue' | 'violet'

export function Button({ variant = 'default', className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'danger' | 'ghost' }) {
  const styles = {
    default: 'bg-white dark:bg-stone-800 border border-stone-300 dark:border-stone-700 hover:bg-stone-100 dark:hover:bg-stone-700',
    primary: 'bg-indigo-600 hover:bg-indigo-700 text-white border border-indigo-700',
    danger: 'bg-white dark:bg-stone-800 border border-red-300 dark:border-red-800 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950',
    ghost: 'hover:bg-stone-200/60 dark:hover:bg-stone-800',
  }[variant]
  return <button {...p} className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors ${styles} ${className}`} />
}

export function Card({ title, actions, children, className = '' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 ${className}`}>
      {(title || actions) && (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 dark:border-stone-800 px-4 py-2.5">
          <h2 className="text-sm font-semibold">{title}</h2>
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  )
}

export function Badge({ children, tone = 'stone', title }: { children: ReactNode; tone?: Tone; title?: string }) {
  const t = {
    stone: 'bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300',
    amber: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
    red: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
    green: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
    blue: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300',
    violet: 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300',
  }[tone]
  return <span title={title} className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${t}`}>{children}</span>
}

/** Release states (architecture §5.6) and change kinds (§5.2) to a colour. */
export function stateTone(s: string): Tone {
  if (['pending', 'retry', 'gathering', 'writing', 'checking', 'running'].includes(s)) return 'amber'
  if (['needs-attention', 'error', 'failed'].includes(s)) return 'red'
  if (['published', 'done', 'bump', 'new'].includes(s)) return 'green'
  if (['ready'].includes(s)) return 'blue'
  if (['skipped', 'already-released', 'component', 'downgrade'].includes(s)) return 'violet'
  return 'stone'
}

export function Markdown({ text }: { text: string }) {
  return <div className="prose-sn" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null
  return <p className="rounded-md bg-red-50 dark:bg-red-950/60 px-3 py-2 text-sm text-red-700 dark:text-red-300">{(error as Error).message}</p>
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-stone-600 dark:text-stone-400">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <span className="mt-1 block text-[11px] text-stone-500">{hint}</span>}
    </label>
  )
}

export const inputCls =
  'w-full rounded-md border border-stone-300 dark:border-stone-700 bg-white dark:bg-stone-950 px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400/60'

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-stone-500">{children}</p>
}

export function Sha({ sha }: { sha: string | null | undefined }) {
  return sha ? <code className="font-mono text-xs text-stone-500">{sha.slice(0, 7)}</code> : <span className="text-stone-400">—</span>
}

export function PageTitle({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-4">
      <h1 className="text-xl font-semibold">{children}</h1>
      {sub && <p className="mt-1 text-sm text-stone-500">{sub}</p>}
    </div>
  )
}
