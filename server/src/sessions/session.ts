import { randomBytes, randomUUID } from 'node:crypto'
import type { Facts } from '../gather/index.js'
import type { OriginRow } from '../origins/index.js'

/** write: the first note · repair: one turn to fix a failed check · regenerate: a person asked again. */
export type SessionKind = 'write' | 'repair' | 'regenerate'

/** A token outlives its session's clock by this much, so a late `finish` still lands. */
export const SESSION_SLACK_S = 600

/**
 * One writer session for one release. Lives in memory only: the token is minted here, handed to
 * the model, and dies with the session (Lamplighter's sessions/session.ts).
 */
export interface Session {
  id: string
  /** A UUID — claude-code's sessionId must be one. */
  agentSessionId: string
  token: string
  kind: SessionKind
  releaseId: number
  origin: OriginRow
  app: string
  commitSha: string
  parentSha: string | null
  facts: Facts
  expiresAt: number
  calls: number
  lastTool?: string
  lastCallAt?: number
  done: { status: 'finished'; body: string; warnings: string[] } | { status: 'cannot'; reason: string } | null
}

export class SessionRegistry {
  private byToken = new Map<string, Session>()

  open(init: Omit<Session, 'token' | 'agentSessionId' | 'calls' | 'done' | 'expiresAt' | 'id'> & { timeoutS: number }): Session {
    const { timeoutS, ...rest } = init
    const s: Session = {
      ...rest,
      id: randomUUID(),
      token: randomBytes(24).toString('base64url'),
      agentSessionId: randomUUID(),
      expiresAt: Date.now() + (timeoutS + SESSION_SLACK_S) * 1000,
      calls: 0,
      done: null,
    }
    this.byToken.set(s.token, s)
    return s
  }

  /** The session a token names, if it is live. */
  lookup(token: string | undefined): Session | undefined {
    if (!token) return undefined
    const s = this.byToken.get(token)
    if (!s) return undefined
    if (Date.now() > s.expiresAt) {
      this.byToken.delete(token)
      return undefined
    }
    return s
  }

  live(): Session[] {
    return [...this.byToken.values()].filter((s) => !s.done && Date.now() <= s.expiresAt)
  }

  close(s: Session): void {
    this.byToken.delete(s.token)
  }
}
