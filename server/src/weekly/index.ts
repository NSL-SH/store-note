import { closeAlert, isOpen, openAlert } from '../alerts/index.js'
import type { App } from '../context.js'
import { now } from '../db/index.js'
import { logEvent } from '../events.js'
import { GhostClient, GhostError, type GhostPost } from '../ghost/client.js'
import { ActionError } from '../releases/actions.js'
import { SETTING, getSetting, setSetting } from '../settings.js'
import { composeArticle, type Article, type PublishedNote } from './compose.js'

/**
 * The weekly article (architecture §5.9): on a day and hour, the notes published on GitHub since the
 * last one become one post on the Ghost site. A week with nothing published makes no post. The post
 * goes out once: its slug is its date, and Ghost is asked for it before every create.
 */

/** An internal Ghost tag (`#`): never shown on the site; it says the post is ours. */
export const OUR_TAG = '#store-note'
const OUR_TAG_SLUG = 'hash-store-note'
const WEEK_MS = 7 * 86_400_000
const RETRY_MS = 3_600_000

export interface ArticleRow {
  id: number
  slot: string
  since: string
  until: string
  slug: string
  title: string | null
  excerpt: string | null
  markdown: string | null
  html: string | null
  release_ids: string
  state: 'pending' | 'posted' | 'draft' | 'empty'
  reason: string | null
  next_try_at: string | null
  ghost_id: string | null
  url: string | null
  created_at: string
  posted_at: string | null
}

/** The latest `day` at `hour`:00 that is not after `at`, in the box's time zone (TZ). */
export function lastSlot(at: Date, day: number, hour: number): Date {
  const d = new Date(at)
  d.setHours(hour, 0, 0, 0)
  d.setDate(d.getDate() - ((d.getDay() - day + 7) % 7))
  if (d > at) d.setDate(d.getDate() - 7)
  return d
}

export function nextSlot(app: App, at = new Date()): Date | null {
  const c = app.config.current.weekly
  if (!c.enabled) return null
  const d = lastSlot(at, c.day, c.hour)
  d.setDate(d.getDate() + 7)
  return d
}

const slugFor = (d: Date) => `app-store-updates-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function notesBetween(app: App, since: Date, until: Date): PublishedNote[] {
  const rows = app.db
    .prepare(
      `SELECT r.id, r.origin, r.app, r.version, r.kind, r.url, r.published_at, v.body,
              (SELECT json_extract(f.json, '$.release.title') FROM facts f WHERE f.release_id = r.id ORDER BY f.id DESC LIMIT 1) AS title
       FROM releases r JOIN revisions v ON v.release_id = r.id AND v.n = r.current_rev
       WHERE r.state = 'published' AND r.url IS NOT NULL
         AND julianday(r.published_at) > julianday(?) AND julianday(r.published_at) <= julianday(?)`,
    )
    .all(since.toISOString(), until.toISOString()) as (Omit<PublishedNote, 'title'> & { version: string; title: string | null })[]
  return rows.map(({ version, ...r }) => ({ ...r, title: r.title ?? `${r.app} v${version}` }))
}

export function ghost(app: App): GhostClient {
  const key = app.secrets.ghostKey()
  const { url } = app.config.current.weekly
  if (!url) throw new ActionError('set the Ghost address first')
  if (!key) throw new ActionError('set the Ghost Admin API key first')
  return new GhostClient(url, key, app.ghostFetch)
}

/** The last seven days as they would be posted now. */
export function preview(app: App, at = new Date()): { count: number; article: Article | null } {
  const since = new Date(at.getTime() - WEEK_MS)
  const notes = notesBetween(app, since, at)
  return { count: notes.length, article: notes.length ? composeArticle(notes, since, at) : null }
}

const editorUrl = (app: App, id: string) => `${app.config.current.weekly.url.replace(/\/+$/, '')}/ghost/#/editor/post/${id}`

/** A person's trial: the last seven days as a draft in Ghost. It is no week's article and moves nothing. */
export async function sendDraft(app: App, by: string): Promise<{ url: string }> {
  const { article } = preview(app)
  if (!article) throw new ActionError('nothing was published in the last seven days')
  try {
    const p = await ghost(app).createPost({ title: article.title, slug: `${slugFor(new Date())}-trial`, html: article.html, custom_excerpt: article.excerpt, status: 'draft', tags: [app.config.current.weekly.tag, OUR_TAG] })
    logEvent(app.db, { code: 'WEEKLY_TRIAL', message: `trial draft sent to Ghost by ${by}` })
    return { url: editorUrl(app, p.id) }
  } catch (err) {
    if (err instanceof GhostError) throw new ActionError(err.message)
    throw err
  }
}

/** Turning it on, or moving its day, starts at the next slot: it never posts for one already past. */
export function scheduleChanged(app: App): void {
  setSetting(app.db, SETTING.weeklyFrom, now())
}

export const listArticles = (app: App, limit = 52) => app.db.prepare('SELECT * FROM articles ORDER BY slot DESC LIMIT ?').all(limit) as ArticleRow[]

/** Pipeline stage. A failure waits an hour and never stops the other stages. */
export async function weeklyStage(app: App, at = new Date()): Promise<void> {
  const c = app.config.current.weekly
  if (!c.enabled) {
    if (isOpen(app.db, 'ghost.post')) closeAlert(app.db, 'ghost.post', 'the weekly article is off')
    return
  }
  const slot = lastSlot(at, c.day, c.hour)
  const from = getSetting(app.db, SETTING.weeklyFrom)
  const known = app.db.prepare('SELECT 1 FROM articles WHERE slot = ?').get(slot.toISOString())
  if (!known && !(from && slot.getTime() <= Date.parse(from))) open(app, slot)
  // Every one still waiting, not only this week's: an article Ghost has refused keeps its turn.
  const due = app.db.prepare("SELECT * FROM articles WHERE state = 'pending' AND (next_try_at IS NULL OR next_try_at <= ?) ORDER BY slot").all(at.toISOString()) as ArticleRow[]
  for (const r of due) await post(app, r, at)
}

function open(app: App, slot: Date): void {
  // From where the last article ended, so nothing falls between two; a week when that is long ago.
  const last = app.db.prepare('SELECT until FROM articles ORDER BY slot DESC LIMIT 1').get() as { until: string } | undefined
  const gap = last ? slot.getTime() - Date.parse(last.until) : Infinity
  const since = new Date(gap > 0 && gap <= 4 * WEEK_MS ? Date.parse(last!.until) : slot.getTime() - WEEK_MS)
  const notes = notesBetween(app, since, slot)
  const a = notes.length ? composeArticle(notes, since, slot) : null
  app.db
    .prepare('INSERT INTO articles (slot, since, until, slug, title, excerpt, markdown, html, release_ids, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(slot.toISOString(), since.toISOString(), slot.toISOString(), slugFor(slot), a?.title ?? null, a?.excerpt ?? null, a?.markdown ?? null, a?.html ?? null, JSON.stringify(a?.release_ids ?? []), a ? 'pending' : 'empty', now())
  if (!a) logEvent(app.db, { code: 'WEEKLY_EMPTY', message: `no weekly article: nothing was published since ${since.toISOString().slice(0, 10)}` })
}

/** Whether a text links to exactly this address (`…-v1.2` is not in `…-v1.2.1`). */
export function linksTo(html: string, url: string): boolean {
  for (let i = html.indexOf(url); i >= 0; i = html.indexOf(url, i + 1)) if (!/[\w.+-]/.test(html[i + url.length] ?? '')) return true
  return false
}

/**
 * Drop the notes an article of ours already shows on the site: a trial draft a person published
 * would otherwise be told again on the next slot. The row as it should be posted, or null when
 * nothing is left.
 */
async function withoutTold(app: App, g: GhostClient, r: ArticleRow): Promise<ArticleRow | null> {
  const [since, until] = [new Date(r.since), new Date(r.until)]
  const live = await g.livePosts(OUR_TAG_SLUG, since)
  if (!live.length) return r
  const notes = notesBetween(app, since, until)
  const left = notes.filter((n) => !live.some((p) => linksTo(p.html ?? '', n.url)))
  if (left.length === notes.length) return r
  const a = left.length ? composeArticle(left, since, until) : null
  if (!a) {
    app.db.prepare("UPDATE articles SET state = 'empty', reason = NULL, next_try_at = NULL, release_ids = '[]' WHERE id = ?").run(r.id)
    closeAlert(app.db, 'ghost.post', 'nothing left to post')
    logEvent(app.db, { code: 'WEEKLY_EMPTY', message: 'no weekly article: every note of the week is already in an article on Ghost' })
    return null
  }
  app.db.prepare('UPDATE articles SET title = ?, excerpt = ?, markdown = ?, html = ?, release_ids = ? WHERE id = ?').run(a.title, a.excerpt, a.markdown, a.html, JSON.stringify(a.release_ids), r.id)
  return { ...r, title: a.title, excerpt: a.excerpt, markdown: a.markdown, html: a.html, release_ids: JSON.stringify(a.release_ids) }
}

async function post(app: App, row: ArticleRow, at: Date): Promise<void> {
  let r = row
  const c = app.config.current.weekly
  try {
    const g = ghost(app)
    // Already there? An answer lost on the way, or a restored database: take it, never post twice.
    const there = await g.postBySlug(r.slug)
    if (there && !there.tags?.some((t) => t.name === OUR_TAG)) throw new GhostError(`a post that is not ours already has the address ${r.slug}`, 409)
    if (!there) {
      const fresh = await withoutTold(app, g, r)
      if (!fresh) return
      r = fresh
    }
    const p: GhostPost = there ?? (await g.createPost({ title: r.title!, slug: r.slug, html: r.html!, custom_excerpt: r.excerpt!, status: c.mode === 'publish' ? 'published' : 'draft', tags: [c.tag, OUR_TAG] }))
    const live = p.status === 'published'
    app.db
      .prepare('UPDATE articles SET state = ?, reason = NULL, next_try_at = NULL, ghost_id = ?, url = ?, posted_at = ? WHERE id = ?')
      .run(live ? 'posted' : 'draft', p.id, live ? p.url : editorUrl(app, p.id), now(), r.id)
    closeAlert(app.db, 'ghost.post', 'the weekly article is on Ghost')
    logEvent(app.db, { code: live ? 'WEEKLY_POSTED' : 'WEEKLY_DRAFTED', message: `${r.title} ${live ? 'posted on' : 'left as a draft in'} Ghost` })
  } catch (err) {
    if (!(err instanceof GhostError || err instanceof ActionError)) throw err
    app.db.prepare('UPDATE articles SET reason = ?, next_try_at = ? WHERE id = ?').run(err.message, new Date(at.getTime() + RETRY_MS).toISOString(), r.id)
    openAlert(app.db, 'ghost.post', 'The weekly article could not be posted to Ghost', `${err.message}. Tried again every hour.`)
    logEvent(app.db, { level: 'warn', code: 'WEEKLY_FAILED', message: err.message })
  }
}

/** After a new key or address: try what is waiting now rather than in an hour. */
export function retryNow(app: App): void {
  app.db.prepare("UPDATE articles SET next_try_at = NULL WHERE state = 'pending'").run()
  app.kick()
}
