import type { CompleteRequest, Driver, SessionRequest, SessionResult } from './types.js'
import { InferenceError, type InferenceFailure } from './types.js'

/**
 * A driver with no model behind it, for tests and the dev stack: it reads the facts through the
 * session's own tools and finishes with a note assembled from them, exactly as an agent would reach
 * the tools. `script` replaces that behaviour in tests (a failure kind, a bad note, a `cannot`).
 */
export type FakeScript = (req: SessionRequest) => Promise<string | void>

export function createFakeDriver(opts: { script?: FakeScript; fail?: InferenceFailure; probe?: boolean; answers?: (prompt: string) => string | undefined } = {}): Driver {
  return {
    name: 'fake',
    mode: 'tool-calling',
    async runSession(req: SessionRequest): Promise<SessionResult> {
      const started = Date.now()
      if (opts.fail) throw new InferenceError(`fake driver: ${opts.fail}`, opts.fail)
      if (opts.script) {
        const text = (await opts.script(req)) ?? ''
        return { text, usage: { wall_ms: Date.now() - started, tokens_in: 1000, tokens_out: 200, turns: 1, models: ['fake'] } }
      }
      const head = await req.exec('get_facts', { part: 'release' })
      const table = await req.exec('get_facts', { part: 'components' })
      const meta = await req.exec('get_facts', { part: 'app' })
      const release = JSON.parse(head) as { title: string; version: string; old_version: string | null; kind: string; commit: { url: string } }
      const app = JSON.parse(meta) as { title: string; tagline: string | null; folders: string[] }
      const body = [
        `## ${release.title}`,
        '',
        release.kind === 'new' ? `**Initial AppStore release: ${app.tagline ?? app.title}.**` : `**Update from v${release.old_version} to v${release.version}.**`,
        '',
        "### What's new",
        `- ${release.kind === 'new' ? `${app.title} is now in the store.` : `${app.title} moves to v${release.version}.`}`,
        '- This note was written by the fake driver of a dev stack, from the facts alone.',
        '',
        '### Updated Components',
        table.trim(),
        '',
        '### Migration Notes',
        release.kind === 'new' ? '- No migration required — this is a first release.' : '- No migration required.',
        ...(app.folders.length ? [`- Data lives in ${app.folders.map((f) => `\`${f}\``).join(', ')}.`] : []),
        '',
        '### Links',
        `- [The store commit](${release.commit.url})`,
      ].join('\n')
      await req.exec('finish', { body, warnings: ['written by the fake driver'] })
      return { text: 'done', usage: { wall_ms: Date.now() - started, tokens_in: 0, tokens_out: 0, turns: 1, models: ['fake'] } }
    },
    async complete(req: CompleteRequest): Promise<SessionResult> {
      const scripted = opts.answers?.(req.prompt)
      if (scripted !== undefined) return { text: scripted, usage: { wall_ms: 0 } }
      return { text: '{"say": "The fake driver answers no questions: choose the claude-code driver in Settings to chat.", "call": null}', usage: { wall_ms: 0 } }
    },
    async probe() {
      return opts.probe === false ? { ok: false, detail: 'fake driver set to fail' } : { ok: true, detail: 'fake driver (no model): notes are placeholders' }
    },
  }
}
