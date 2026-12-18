import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import YAML from 'yaml'

/**
 * The writer protocol (architecture §6): `protocol/writer.md` on the data volume, its frontmatter
 * read here only and carried over byte for byte on an edit; every save a revision in `.history/`
 * plus a line in `log.jsonl`. A fresh volume is seeded from `seed/protocol/writer.md`, and an
 * unedited copy (its sha256 listed in `seed/protocol/history.json`) is upgraded at boot.
 */

export interface Frontmatter {
  required_sections: string[]
}

export interface Protocol {
  text: string
  /** The frontmatter block as written, `---` lines included, or '' when there is none. */
  head: string
  body: string
  frontmatter: Frontmatter
  sha256: string
}

export interface ProtocolLogEntry {
  at: string
  sha256: string
  by: string
  why: string
  previous: string | null
}

export const sha256 = (t: string) => createHash('sha256').update(t).digest('hex')

export function parseProtocol(text: string): Protocol {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  const head = m ? m[0] : ''
  let fm: Partial<Frontmatter> = {}
  if (m) {
    try {
      fm = (YAML.parse(m[1]!) ?? {}) as Partial<Frontmatter>
    } catch {
      fm = {}
    }
  }
  const req = Array.isArray(fm.required_sections) ? fm.required_sections.filter((s): s is string => typeof s === 'string') : []
  return { text, head, body: text.slice(head.length), frontmatter: { required_sections: req }, sha256: sha256(text) }
}

export class ProtocolStore {
  readonly dir: string
  readonly file: string
  private readonly history: string
  private readonly log: string

  constructor(dataDir: string, private readonly seedDir: string) {
    this.dir = join(dataDir, 'protocol')
    this.file = join(this.dir, 'writer.md')
    this.history = join(this.dir, '.history')
    this.log = join(this.dir, 'log.jsonl')
  }

  /** Seed a fresh volume; upgrade a copy nobody edited. Returns what it did, for the event log. */
  ensure(): 'seeded' | 'upgraded' | 'kept' {
    mkdirSync(this.history, { recursive: true })
    const seedPath = join(this.seedDir, 'protocol', 'writer.md')
    const seed = existsSync(seedPath) ? readFileSync(seedPath, 'utf8') : null
    if (!existsSync(this.file)) {
      if (!seed) throw new Error(`no protocol on the volume and no seed at ${seedPath}`)
      this.write(seed, 'seed', 'first boot')
      return 'seeded'
    }
    if (!seed) return 'kept'
    const live = readFileSync(this.file, 'utf8')
    const known = this.seedHistory()
    if (sha256(live) !== sha256(seed) && known.includes(sha256(live))) {
      this.write(seed, 'seed', 'upgraded an unedited copy of an earlier seed')
      return 'upgraded'
    }
    return 'kept'
  }

  private seedHistory(): string[] {
    const p = join(this.seedDir, 'protocol', 'history.json')
    if (!existsSync(p)) return []
    try {
      const j = JSON.parse(readFileSync(p, 'utf8')) as { sha256?: string[] }
      return j.sha256 ?? []
    } catch {
      return []
    }
  }

  read(): Protocol {
    return parseProtocol(readFileSync(this.file, 'utf8'))
  }

  /**
   * Save a new body. The frontmatter is the live one, byte for byte: the UI and `edit_protocol`
   * change the prose only. A body identical to the live one is not a revision.
   */
  saveBody(body: string, by: string, why: string): Protocol {
    const cur = this.read()
    const text = cur.head + body.replace(/^\s*---[\s\S]*?---\s*\n/, '')
    if (text === cur.text) return cur
    if (!body.trim()) throw new Error('the protocol cannot be empty')
    this.write(text, by, why)
    return this.read()
  }

  /** Restoring is a forward save of an earlier revision's prose (its frontmatter is not restored). */
  restore(sha: string, by: string): Protocol {
    const old = this.revision(sha)
    if (old === null) throw new Error(`no revision ${sha}`)
    return this.saveBody(parseProtocol(old).body, by, `restored ${sha.slice(0, 12)}`)
  }

  revision(sha: string): string | null {
    if (!/^[0-9a-f]{64}$/.test(sha)) return null
    const p = join(this.history, `${sha}.md`)
    return existsSync(p) ? readFileSync(p, 'utf8') : null
  }

  entries(): ProtocolLogEntry[] {
    if (!existsSync(this.log)) return []
    return readFileSync(this.log, 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as ProtocolLogEntry]
        } catch {
          return []
        }
      })
      .reverse()
  }

  private write(text: string, by: string, why: string): void {
    const previous = existsSync(this.file) ? sha256(readFileSync(this.file, 'utf8')) : null
    const sha = sha256(text)
    writeFileSync(join(this.history, `${sha}.md`), text)
    writeFileSync(this.file, text)
    const entry: ProtocolLogEntry = { at: new Date().toISOString(), sha256: sha, by, why: why.slice(0, 500), previous }
    appendFileSync(this.log, JSON.stringify(entry) + '\n')
  }
}
