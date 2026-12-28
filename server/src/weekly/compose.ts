import MarkdownIt from 'markdown-it'

/**
 * The weekly article's text (architecture §5.9), put together by code from the published notes: no
 * agent call, and nothing in it that a checked note does not already say.
 */

export interface PublishedNote {
  id: number
  origin: string
  app: string
  title: string
  kind: 'new' | 'bump'
  url: string
  published_at: string
  body: string
}

export interface Article {
  title: string
  excerpt: string
  markdown: string
  html: string
  release_ids: number[]
}

const MAX_BULLETS = 3

/** The note's bold one-liner, without the "Update from v1 to v2:" the heading already says. */
export function summaryOf(body: string, title = ''): string | null {
  const line = body.split('\n').map((l) => /^\*\*(.+)\*\*$/.exec(l.trim())?.[1]).find(Boolean)
  if (!line) return null
  const s = line.replace(/^(update from \S+ to \S+?|initial appstore release)\s*:\s*/i, '').trim()
  if (!s) return null
  // A name keeps its own spelling: "slskd, a web client …".
  const word = /^[\w.-]+/.exec(s)?.[0].toLowerCase()
  return word && title.toLowerCase().split(/\s/).includes(word) ? s : s[0]!.toUpperCase() + s.slice(1)
}

/** The top-level bullets under a `### heading`, each with its wrapped lines joined. */
export function bulletsOf(body: string, heading: string): string[] {
  const out: string[] = []
  let inside = false
  for (const line of body.split('\n')) {
    const h = /^#{1,6}\s+(.*?)\s*$/.exec(line)
    if (h) {
      inside = h[1]!.toLowerCase().startsWith(heading.toLowerCase())
      continue
    }
    if (!inside) continue
    const b = /^[-*]\s+(.*)$/.exec(line)
    if (b) out.push(b[1]!.trim())
    else if (out.length && /^\s+\S/.test(line) && !/^\s+[-*]\s/.test(line)) out[out.length - 1] += ` ${line.trim()}`
  }
  return out
}

const day = (d: Date, year: boolean) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(year ? { year: 'numeric' } : {}) })

export function periodLabel(from: Date, to: Date): string {
  if (from.getMonth() === to.getMonth() && from.getFullYear() === to.getFullYear() && from.getDate() !== to.getDate()) return `${from.getDate()}–${day(to, true)}`
  return `${day(from, from.getFullYear() !== to.getFullYear())} – ${day(to, true)}`
}

function entry(n: PublishedNote, earlier: PublishedNote[]): string {
  const out = [`### ${n.title}`, '']
  const summary = summaryOf(n.body, n.title)
  if (summary) out.push(summary, '')
  const news = bulletsOf(n.body, "What's new").slice(0, MAX_BULLETS)
  if (news.length) out.push(...news.map((b) => `- ${b}`), '')
  const breaking = bulletsOf(n.body, 'Breaking Changes')
  if (breaking.length) out.push('**Before you update:**', '', ...breaking.map((b) => `- ${b}`), '')
  if (earlier.length) out.push(`Also this week: ${earlier.map((e) => `[${e.title}](${e.url})`).join(', ')}.`, '')
  out.push(`[Full release note](${n.url})`, '')
  return out.join('\n')
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

export function composeArticle(notes: PublishedNote[], from: Date, to: Date): Article {
  // One entry per app: its newest version, the week's earlier ones linked under it.
  const apps = new Map<string, PublishedNote[]>()
  for (const n of [...notes].sort((a, b) => b.published_at.localeCompare(a.published_at) || b.id - a.id)) {
    const k = `${n.origin}~${n.app}`
    apps.set(k, [...(apps.get(k) ?? []), n])
  }
  const entries = [...apps.values()].map((all) => ({ head: all[0]!, earlier: all.slice(1), isNew: all.some((n) => n.kind === 'new') }))
  entries.sort((a, b) => a.head.title.localeCompare(b.head.title, 'en', { sensitivity: 'base' }))
  const fresh = entries.filter((e) => e.isNew)
  const updated = entries.filter((e) => !e.isNew)
  const counts = [fresh.length ? plural(fresh.length, 'new app') : '', updated.length ? plural(updated.length, 'updated app') : ''].filter(Boolean).join(' and ')

  const md = [`This week in the app store: ${counts}.`, '']
  if (fresh.length) md.push('## New apps', '', ...fresh.map((e) => entry(e.head, e.earlier)))
  if (updated.length) md.push('## Updates', '', ...updated.map((e) => entry(e.head, e.earlier)))
  const markdown = md.join('\n').trim() + '\n'

  const names = [...fresh, ...updated].map((e) => e.head.title.replace(/ v\S+$/, ''))
  let excerpt = `${counts[0]!.toUpperCase()}${counts.slice(1)}: ${names.join(', ')}.`
  // Ghost refuses an excerpt over 300 characters.
  for (let n = names.length - 1; excerpt.length > 280 && n > 0; n--) excerpt = `${counts}: ${names.slice(0, n).join(', ')} and ${names.length - n} more.`

  return {
    title: `App store updates: ${periodLabel(from, to)}`,
    excerpt: excerpt.slice(0, 300),
    markdown,
    html: toHtml(markdown),
    release_ids: notes.map((n) => n.id),
  }
}

const md = new MarkdownIt({ html: false, linkify: false })
md.disable('image')
// Notes are checked for https links; a link that is anything else stays text here too.
md.validateLink = (url) => /^https:\/\//i.test(url)

export const toHtml = (markdown: string): string => md.render(markdown)
