import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import { api } from '../api'

const NAV = [
  { to: '/', label: 'Releases', icon: '📰', end: true },
  { to: '/weekly', label: 'Weekly article', icon: '🗞️' },
  { to: '/commits', label: 'Commits', icon: '🧾' },
  { to: '/apps', label: 'Apps', icon: '📦' },
  { to: '/protocol', label: 'Protocol', icon: '📝' },
  { to: '/chat', label: 'Chat', icon: '💬' },
  { to: '/status', label: 'Status', icon: '🩺' },
  { to: '/usage', label: 'Usage', icon: '📊' },
  { to: '/settings', label: 'Settings', icon: '⚙️' },
]

export default function Layout({ children }: { children: ReactNode }) {
  const overview = useQuery({ queryKey: ['overview'], queryFn: api.overview, refetchInterval: 10_000 })
  const o = overview.data
  return (
    <div className="min-h-screen md:flex">
      <aside className="md:w-56 md:shrink-0 md:border-r border-b md:border-b-0 border-stone-200 dark:border-stone-800 bg-stone-100/60 dark:bg-stone-900/60">
        <div className="flex items-center gap-2 px-4 py-4">
          <img src="/icon.svg" alt="" className="h-7 w-7" />
          <div>
            <div className="font-semibold leading-tight">Store Note</div>
            <div className="text-[11px] text-stone-500">release notes for the store</div>
          </div>
        </div>
        <nav className="flex md:flex-col gap-1 px-2 pb-2 overflow-x-auto">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                `flex items-center gap-2 rounded-md px-3 py-2 text-sm whitespace-nowrap ${isActive ? 'bg-white dark:bg-stone-800 font-medium shadow-sm' : 'text-stone-600 dark:text-stone-400 hover:bg-white/60 dark:hover:bg-stone-800/60'}`
              }
            >
              <span aria-hidden>{n.icon}</span>
              {n.label}
              {n.to === '/' && o?.needs_attention ? <span className="ml-auto rounded-full bg-red-500 px-1.5 text-[11px] font-semibold text-white">{o.needs_attention}</span> : null}
              {n.to === '/status' && o?.alerts ? <span className="ml-auto rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold text-stone-950">{o.alerts}</span> : null}
            </NavLink>
          ))}
        </nav>
        <div className="hidden md:block px-4 py-3 text-[11px] text-stone-500 space-y-1">
          {overview.error ? <div className="text-red-600">API unreachable</div> : null}
          {o && (
            <>
              <div>{o.armed ? <span className="text-emerald-600 dark:text-emerald-400">publishing armed</span> : <span className="text-amber-600 dark:text-amber-400">publishing disarmed</span>}</div>
              <div>{o.queued} queued · {o.ready} ready</div>
              <div>v{o.version}</div>
            </>
          )}
        </div>
      </aside>
      <main className="flex-1 min-w-0 p-4 md:p-6">{children}</main>
    </div>
  )
}
