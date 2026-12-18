import type { ConfigStore } from './config/index.js'
import type { Db } from './db/index.js'
import type { Env } from './env.js'
import type { Secrets } from './secrets.js'

/** Everything a route, a job or a tool needs, built once in index.ts. Services join it as milestones land. */
export interface App {
  db: Db
  env: Env
  config: ConfigStore
  secrets: Secrets
  /** Ask the queue to look now rather than at its next tick. */
  kick(): void
}
