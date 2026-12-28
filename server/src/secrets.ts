import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type SecretName = 'github-token' | 'webhook-secret' | 'ghost-key'

/**
 * The secrets that live as files on the volume (architecture §7): `github-token`,
 * `webhook-secret` and `ghost-key`, all 0600. Write-only over HTTP (invariant 1, 11): no route or tool returns
 * one (the webhook secret's reveal aside); Settings shows `masked()` and whether one is set.
 */
export class Secrets {
  constructor(private readonly dataDir: string) {}

  private file(name: SecretName) {
    return join(this.dataDir, name)
  }

  private read(name: SecretName): string | undefined {
    const f = this.file(name)
    if (!existsSync(f)) return undefined
    const v = readFileSync(f, 'utf8').trim()
    return v || undefined
  }

  private write(name: SecretName, value: string | null): void {
    const f = this.file(name)
    if (value === null) {
      rmSync(f, { force: true })
      return
    }
    writeFileSync(f, value.trim() + '\n', { mode: 0o600 })
    try {
      chmodSync(f, 0o600)
    } catch {
      /* not every filesystem keeps modes (Windows dev) */
    }
  }

  githubToken(): string | undefined {
    return this.read('github-token')
  }

  setGithubToken(value: string | null): void {
    this.write('github-token', value)
  }

  /** Seeds the token from env once; the file wins afterwards. */
  seedGithubToken(value: string | undefined): void {
    if (value && !this.githubToken()) this.setGithubToken(value)
  }

  /** The Ghost custom integration's Admin API key, `id:secret`. */
  ghostKey(): string | undefined {
    return this.read('ghost-key')
  }

  setGhostKey(value: string | null): void {
    this.write('ghost-key', value)
  }

  webhookSecret(): string {
    const v = this.read('webhook-secret')
    if (v) return v
    const fresh = randomBytes(32).toString('hex')
    this.write('webhook-secret', fresh)
    return fresh
  }

  rotateWebhookSecret(): string {
    this.write('webhook-secret', null)
    return this.webhookSecret()
  }
}
