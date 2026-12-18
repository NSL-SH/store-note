import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConfigStore } from './config/index.js'
import type { App } from './context.js'
import { openDb } from './db/index.js'
import { loadEnv } from './env.js'
import type { GitHubClient } from './github/client.js'
import { syncOrigins } from './origins/index.js'
import { Secrets } from './secrets.js'
import { ProtocolStore } from './protocol/index.js'
import { SessionRegistry } from './sessions/session.js'
import { createFakeDriver } from './inference/fake.js'
import type { Driver } from './inference/types.js'

/** Test-only: an App over a temp volume and an in-memory database, with GitHub stubbed. */
export function testApp(github: Partial<GitHubClient> = {}, envOverrides: Record<string, string> = {}, driver: Driver = createFakeDriver()): App & { dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'store-note-'))
  const env = loadEnv({ STORE_NOTE_DATA_DIR: dir, STORE_NOTE_SEED_DIR: join(process.cwd(), 'seed'), STORE_NOTE_CALLBACK_URL: 'http://store-note.test', STORE_NOTE_ORIGINS: 'yundera=Yundera/AppStore@main:Apps', STORE_NOTE_INFERENCE_DRIVER: 'fake', ...envOverrides })
  const db = openDb(':memory:')
  const config = new ConfigStore(join(dir, 'config.yaml'), env)
  syncOrigins(db, config.current.origins)
  const app = {
    dir,
    db,
    env,
    config,
    secrets: new Secrets(dir),
    github: github as GitHubClient,
    protocol: (() => {
      const p = new ProtocolStore(dir, env.seedDir)
      p.ensure()
      return p
    })(),
    sessions: new SessionRegistry(),
    driver: () => driver,
    kick: () => {},
    pollNow: async () => ({ added: 0, note: '' }),
  } as App & { dir: string }
  return app
}

/** A minimal compose: one service, an optional x-compose-app.version. */
export function compose(opts: { image: string; version?: string; extra?: Record<string, string>; main?: string }): string {
  const services = [`  app:\n    image: ${opts.image}`, ...Object.entries(opts.extra ?? {}).map(([n, img]) => `  ${n}:\n    image: ${img}`)].join('\n')
  const xca = [`x-compose-app:`, `  main: ${opts.main ?? 'app'}`, ...(opts.version ? [`  version: "${opts.version}"`] : []), `  title:`, `    en_us: Demo`].join('\n')
  return `services:\n${services}\n${xca}\n`
}
