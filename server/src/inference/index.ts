import type { Config } from '../config/index.js'
import type { Db } from '../db/index.js'
import { SETTING, getSetting } from '../settings.js'
import { createClaudeCodeDriver } from './claude-code.js'
import { createFakeDriver } from './fake.js'
import type { Driver } from './types.js'

/** Built per use from the live config, so a Settings change applies to the next session. */
export function driverFor(config: Config, db: Db): Driver {
  const inf = config.inference
  if (inf.driver === 'fake') return createFakeDriver()
  const bearer = getSetting(db, SETTING.inferenceBearer) || undefined
  return createClaudeCodeDriver({ url: inf.url, tool: inf.tool, via: inf.via, bearer, workdir: inf.workdir || undefined })
}
