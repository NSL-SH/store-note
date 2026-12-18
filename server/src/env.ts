import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Everything read from the environment, once, at boot. Inference, origins, the callback URL and
 * the GitHub token only *seed* the volume on first boot; afterwards config.yaml (and the Settings
 * page that writes it) is what runs.
 */
export interface Env {
  dataDir: string
  port: number
  host: string
  logLevel: string
  publicDir: string
  seedDir: string
  /** Seeds the admin MCP token (kept in the db) on first boot. Unset: one is generated and shown in Settings. */
  adminMcpToken?: string
  /** Hosts of the access gate. Set: /api/v1 answers only TCP peers that are one of them (gate.ts). */
  gateHosts?: string[]
  seed: {
    callbackUrl?: string
    inferenceDriver?: string
    inferenceUrl?: string
    inferenceTool?: string
    inferenceVia?: string
    inferenceBearer?: string
    /** `id=owner/repo@ref:apps_path`, comma separated. */
    origins?: string
    githubToken?: string
  }
}

const here = fileURLToPath(new URL('.', import.meta.url))

export function loadEnv(e: NodeJS.ProcessEnv = process.env): Env {
  const gateHosts = (e.STORE_NOTE_GATE_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return {
    dataDir: e.STORE_NOTE_DATA_DIR ?? '/DATA',
    port: Number(e.STORE_NOTE_PORT ?? 8080),
    host: e.STORE_NOTE_HOST ?? '0.0.0.0',
    logLevel: e.STORE_NOTE_LOG_LEVEL ?? 'info',
    // src/ (tsx) and dist/ (built) are both one level under server/.
    publicDir: join(here, '..', 'public'),
    seedDir: e.STORE_NOTE_SEED_DIR ?? join(here, '..', '..', 'seed'),
    adminMcpToken: e.STORE_NOTE_ADMIN_MCP_TOKEN || undefined,
    gateHosts: gateHosts.length ? gateHosts : undefined,
    seed: {
      callbackUrl: e.STORE_NOTE_CALLBACK_URL || undefined,
      inferenceDriver: e.STORE_NOTE_INFERENCE_DRIVER || undefined,
      inferenceUrl: e.STORE_NOTE_INFERENCE_URL || undefined,
      inferenceTool: e.STORE_NOTE_INFERENCE_TOOL || undefined,
      inferenceVia: e.STORE_NOTE_INFERENCE_VIA || undefined,
      inferenceBearer: e.STORE_NOTE_INFERENCE_BEARER || undefined,
      origins: e.STORE_NOTE_ORIGINS || undefined,
      githubToken: e.STORE_NOTE_GITHUB_TOKEN || undefined,
    },
  }
}
