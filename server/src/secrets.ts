import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The two secrets that live as files on the volume (architecture §7): `github-token` and
 * `webhook-secret`, both 0600. Write-only over HTTP (invariant 1, 11): no route or tool returns
 * either; Settings shows `masked()` and whether one is set.
 */
export class Secrets {
  constructor(private readonly dataDir: string) {}

  private file(name: 'github-token' | 'webhook-secret') {
    return join(this.dataDir, name)
  }

  private read(name: 'github-token' | 'webhook-secret'): string | undefined {
    const f = this.file(name)
    if (!existsSync(f)) return undefined
    const v = readFileSync(f, 'utf8').trim()
    return v || undefined
  }

  private write(name: 'github-token' | 'webhook-secret', value: string | null): void {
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
