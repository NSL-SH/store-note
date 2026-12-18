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

  const app: App = { db, env, config, secrets, kick: () => {} }

  const f = Fastify({ logger: { level: env.logLevel }, disableRequestLogging: true, bodyLimit: 5 * 1024 * 1024, trustProxy: true })
  registerGateGuard(f, env.gateHosts)
  registerApi(f, app)
  registerStatus(f, db)
  if (existsSync(env.publicDir)) {
    await f.register(fastifyStatic, { root: env.publicDir, wildcard: false })
    f.setNotFoundHandler((req, reply) => {
      if (/^\/(api|mcp|hooks|status)(\/|$)/.test(req.url)) return reply.code(404).send({ error: 'not found' })
      return reply.sendFile('index.html')
    })
  }

  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.on(sig, () => void f.close().then(() => process.exit(0)))
  }

  await f.listen({ port: env.port, host: env.host })
  logEvent(db, { code: 'STARTED', message: `Store Note ${VERSION} started` })

  const trimLog = () => {
    const n = trimEvents(db, config.current.intake.events_keep_days)
    if (n) logEvent(db, { code: 'EVENTS_TRIMMED', message: `${n} log rows older than ${config.current.intake.events_keep_days} days deleted` })
  }
  trimLog()
  setInterval(trimLog, 24 * 3600 * 1000).unref()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
