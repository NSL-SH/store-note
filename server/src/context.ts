import type { ConfigStore } from './config/index.js'
import type { Db } from './db/index.js'
import type { Env } from './env.js'
import type { GitHubClient } from './github/client.js'
import type { Secrets } from './secrets.js'
import type { Driver } from './inference/types.js'
import type { ProtocolStore } from './protocol/index.js'
import type { SessionRegistry } from './sessions/session.js'

/** Everything a route, a job or a tool needs, built once in index.ts. */
export interface App {
  db: Db
  env: Env
  config: ConfigStore
  secrets: Secrets
  github: GitHubClient
  protocol: ProtocolStore
  sessions: SessionRegistry
  /** The inference backend, built from the live config on each use (tests hand in their own). */
  driver(): Driver
  /** Tests hand in a Ghost; unset, the real `fetch`. */
  ghostFetch?: typeof fetch
  /** Ask the pipeline to look now rather than at its next tick. */
  kick(): void
  /** Poll one store now (a webhook that could not be trusted, a person's request). */
  pollNow(originId: string): Promise<{ added: number; note: string }>
}
