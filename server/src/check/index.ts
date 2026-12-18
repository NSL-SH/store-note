import type { Facts } from '../gather/index.js'
import { noteComponents } from '../gather/render.js'
import type { Frontmatter } from '../protocol/index.js'

/**
 * The code check of a revision (architecture §5.5). Problems block publishing and get one repair
 * turn; warnings (from `finish`) never block.
 */

export interface CheckResult {
  ok: boolean
  problems: string[]
}

/** The same shapes the token scrubber removes, plus the common provider keys. */
const SECRET = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
]

const HTML_BLOCKED = /<\s*(script|iframe|form|object|embed|style)\b/i

const headings = (body: string) =>
  body
    .split('\n')
    .map((l) => /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(l)?.[1]?.trim().toLowerCase())
    .filter((h): h is string => !!h)

export function checkBody(body: string, facts: Facts, fm: Frontmatter, limits: { min_chars: number; max_chars: number }): CheckResult {
  const problems: string[] = []
  const len = body.trim().length
  if (len < limits.min_chars) problems.push(`the note is ${len} characters; at least ${limits.min_chars} are expected`)
  if (len > limits.max_chars) problems.push(`the note is ${len} characters; at most ${limits.max_chars} are allowed`)

  const hs = headings(body)
  for (const want of fm.required_sections) {
    if (!hs.some((h) => h === want.toLowerCase() || h.startsWith(want.toLowerCase()))) problems.push(`the "${want}" section is missing (a "### ${want}" heading)`)
  }

  const v = facts.release.version
  if (!body.includes(v)) problems.push(`the note does not name the version ${v}`)
  for (const c of noteComponents(facts)) {
    if (c.after && !body.includes(c.after)) problems.push(`the component ${c.service} (${c.image}) and its version ${c.after} are not in the note: keep the Updated Components table as given`)
  }

  for (const m of body.matchAll(/\]\(\s*<?([^)\s>]+)/g)) {
    const url = m[1]!
    if (url.startsWith('#')) continue
    if (!/^https:\/\//i.test(url)) problems.push(`link ${url.slice(0, 80)} is not https://`)
  }
  for (const m of body.matchAll(/(?<![\w(<])(http:\/\/[^\s)>\]]+)/gi)) problems.push(`plain http URL ${m[1]!.slice(0, 80)}`)
  const tag = HTML_BLOCKED.exec(body)
  if (tag) problems.push(`raw HTML <${tag[1]}> is not allowed`)
  for (const m of body.matchAll(/<\s*img\b[^>]*\bsrc\s*=\s*["']?([^"'\s>]+)/gi)) if (!/^https:\/\//i.test(m[1]!)) problems.push(`image ${m[1]!.slice(0, 80)} is not https://`)

  body.split('\n').forEach((line, i) => {
    if (SECRET.some((re) => re.test(line))) problems.push(`line ${i + 1} looks like a secret`)
  })
  if (/<!--\s*store-note\b/i.test(body)) problems.push('the note must not carry a store-note marker: Store Note adds it')

  return { ok: problems.length === 0, problems: [...new Set(problems)] }
}
