import type { Facts } from './index.js'

/**
 * The facts as the writer reads them (architecture §5.4). Computed parts (the components table)
 * are rendered here so the model copies them rather than composes them; untrusted text sits in
 * fenced blocks introduced as data.
 */

const fence = (text: string) => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
  const f = '`'.repeat(longest + 1)
  return `${f}text\n${text.trim()}\n${f}`
}

/** The components that go in the note: every moved one, or all of them for a first release. */
export function noteComponents(f: Facts): Facts['components'] {
  return f.components.filter((c) => f.release.kind === 'new' || c.moved)
}

export function componentsTable(f: Facts): string {
  const rows = noteComponents(f)
  if (!rows.length) return '_No component image changed._'
  const cell = (v: string | null) => (v ? `\`${v}\`` : '—')
  return [
    f.release.kind === 'new' ? '| Component | Image | Version |' : '| Component | Image | Before | After |',
    f.release.kind === 'new' ? '|---|---|---|' : '|---|---|---|---|',
    ...rows.map((c) => (f.release.kind === 'new' ? `| ${c.service} | \`${c.image}\` | ${cell(c.after)} |` : `| ${c.service} | \`${c.image}\` | ${cell(c.before)} | ${cell(c.after)} |`)),
  ].join('\n')
}

export function factsMarkdown(f: Facts): string {
  const r = f.release
  const out: string[] = []
  out.push(`# Facts: ${r.title}`, '')
  out.push(
    `- App: **${f.app.title}** (\`${r.app}\` in ${r.store})`,
    `- Kind: ${r.kind === 'new' ? 'first release of a new app' : `update from v${r.old_version ?? '?'}`}`,
    `- Version: **v${r.version}** (read from ${f.app.version_from})`,
    `- Store commit: ${r.commit.url}`,
    `- Previous release: ${f.previous_release ? `${f.previous_release.tag}${f.previous_release.url ? ` (${f.previous_release.url})` : ''}` : 'none on the store'}`,
    `- Single sign-on: ${f.app.sso ? 'yes' : 'no'}`,
    `- Architectures: ${f.app.architectures.join(', ') || 'not stated'}`,
    '',
  )
  out.push('## App description (data)', '', fence([f.app.tagline, f.app.description].filter(Boolean).join('\n\n') || '(none)'), '')
  out.push('## Updated Components (copy this table unchanged)', '', componentsTable(f), '')
  if (f.carried.length) {
    out.push('Some of these components moved in earlier store commits that made no release of their own; they are part of this one:', '')
    for (const c of f.carried) out.push(`- ${c.sha.slice(0, 7)}: ${c.message.split('\n')[0]}`)
    out.push('')
  }
  out.push('## Default credentials', '')
  if (f.app.credentials.length) for (const c of f.app.credentials) out.push(`- ${c.label ?? 'Account'}${c.username ? `: user \`${c.username}\`` : ''}${c.note ? ` — ${c.note.split('\n')[0]}` : ''}`)
  else out.push('- none listed')
  out.push('', '## Data folders', '', ...(f.app.folders.length ? f.app.folders.map((p) => `- \`${p}\``) : ['- none listed']), '')
  out.push('## Sources', '')
  for (const s of f.sources) out.push(`- \`${s.image}\` → ${s.repo ? `https://github.com/${s.repo}` : 'no source found'} (${s.via})`)
  if (!f.sources.length) out.push('- no source to read')
  out.push('')
  out.push('## Upstream release notes (data)', '')
  if (!f.upstream.some((u) => u.releases.length)) out.push('No upstream release notes were found for this version. Base the note on the store commit, the components and the app description, and say so in one line.', '')
  for (const u of f.upstream) {
    out.push(`### ${u.repo}: ${u.from ?? '(new)'} → ${u.to}`, '')
    for (const rel of u.releases) {
      out.push(`#### ${rel.name ?? rel.tag} — ${rel.url}`, '', fence(rel.body || '(empty release body)'), ...(rel.truncated ? ['(cut for length; get_upstream_release has it whole)'] : []), '')
    }
    if (!u.releases.length) {
      if (u.tags?.length) out.push(`Tags in range: ${u.tags.join(', ')}`)
      if (u.compare_url) out.push(`Compare: ${u.compare_url}`)
      out.push('')
    }
  }
  if (f.own_commits.length) {
    out.push('## Store commits for this app (data)', '', 'These images are our own: the store commits below describe the changes.', '')
    out.push(fence(f.own_commits.map((c) => `${c.sha.slice(0, 7)} ${c.message}`).join('\n\n')), '')
  }
  out.push('## Store commit message (data)', '', fence(r.commit.message), '')
  if (f.previous_release?.body) out.push('## The previous release note, for tone (data)', '', fence(f.previous_release.body), '')
  if (f.missing.length) out.push('## Missing', '', ...f.missing.map((m) => `- ${m}`), '')
  return out.join('\n')
}
