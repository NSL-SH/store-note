import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import { registerApi } from './api/index.js'
import { registerGateGuard } from './api/gate.js'
import { registerStatus } from './api/status.js'
import { ConfigStore } from './config/index.js'
import type { App } from './context.js'
import { openDb } from './db/index.js'
import { loadEnv } from './env.js'
import { logEvent, trimEvents } from './events.js'
import { Secrets } from './secrets.js'
import { GitHubClient } from './github/client.js'
import { registerHooks } from './hooks/index.js'
import { syncOrigins } from './origins/index.js'
import { SourcesFile } from './gather/sources.js'
import { Pipeline } from './pipeline/index.js'
import { ProtocolStore } from './protocol/index.js'
import { SessionRegistry } from './sessions/session.js'
import { driverFor } from './inference/index.js'
import { WriterQueue } from './queue/index.js'
import { publishStage } from './publish/index.js'
import { weeklyStage } from './weekly/index.js'
import { statusStage } from './status/index.js'
import { watchStage } from './status/watch.js'
import { registerMcp } from './mcp/index.js'
import { registerWs } from './api/ws.js'
import { SETTING, getOrCreateSecret, getSetting, setSetting } from './settings.js'
import { VERSION } from './version.js'

/** The composition root: read it first. Services are built in dependency order and wired by callback. */
async function main() {
  const env = loadEnv()
  mkdirSync(env.dataDir, { recursive: true })
  const db = openDb(join(env.dataDir, 'store-note.db'))
  const config = new ConfigStore(join(env.dataDir, 'config.yaml'), env)
  const secrets = new Secrets(env.dataDir)
  secrets.seedGithubToken(env.seed.githubToken)
  secrets.webhookSecret()
  getOrCreateSecret(db, SETTING.adminMcpToken, env.adminMcpToken)
  if (env.seed.inferenceBearer && !getSetting(db, SETTING.inferenceBearer)) setSetting(db, SETTING.inferenceBearer, env.seed.inferenceBearer)

  syncOrigins(db, config.current.origins)
  SourcesFile.in(env.dataDir).ensure(env.seedDir)
  const github = new GitHubClient({ token: () => secrets.githubToken() })
  const protocol = new ProtocolStore(env.dataDir, env.seedDir)
  const seeded = protocol.ensure()

  let pipeline: Pipeline | undefined
  const app: App = {
    db, env, config, secrets, github, protocol,
    sessions: new SessionRegistry(),
    driver: () => driverFor(config.current, db),
    kick: () => pipeline?.nudge(),
    pollNow: (id) => pipeline!.pollNow(id),
  }
  pipeline = new Pipeline(app)
  const queue = new WriterQueue(app)
  queue.recover()
  pipeline.stages.push(queue.stage, publishStage, statusStage, (a) => watchStage(a), (a) => weeklyStage(a))

  const f = Fastify({ logger: { level: env.logLevel }, disableRequestLogging: true, bodyLimit: 5 * 1024 * 1024, trustProxy: true })
  registerGateGuard(f, env.gateHosts)
  registerHooks(f, app, (id) => app.pollNow(id))
  registerWs(f, app)
  registerApi(f, app)
  registerMcp(f, app)
  registerStatus(f, db)
  if (existsSync(env.publicDir)) {
    await f.register(fastifyStatic, { root: env.publicDir, wildcard: false })
    f.setNotFoundHandler((req, reply) => {
      // `/status` itself is the Status page; only what is under it (the probe) is API.
      if (/^\/(api|mcp|hooks)(\/|$)|^\/status\//.test(req.url)) return reply.code(404).send({ error: 'not found' })
      return reply.sendFile('index.html')
    })
  }

  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => {
      pipeline?.stop()
      void f.close().then(() => process.exit(0))
    })
  }

  await f.listen({ port: env.port, host: env.host })
  logEvent(db, { code: 'STARTED', message: `Store Note ${VERSION} started` })
  if (seeded !== 'kept') logEvent(db, { code: 'PROTOCOL_SEEDED', message: `writer protocol ${seeded} from the image's seed` })

  const trimLog = () => {
    const n = trimEvents(db, config.current.intake.events_keep_days)
    if (n) logEvent(db, { code: 'EVENTS_TRIMMED', message: `${n} log rows older than ${config.current.intake.events_keep_days} days deleted` })
  }
  trimLog()
  setInterval(trimLog, 24 * 3600 * 1000).unref()
  pipeline.start()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
