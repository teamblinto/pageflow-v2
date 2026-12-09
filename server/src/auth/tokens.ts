import type { Id } from '@pageflow/shared'
import type { Db } from '../db'
import { isoIn, nowIso, randomToken, sha256 } from '../util'

type Kind = 'setup' | 'reset'
const LIVE = 'used_at IS NULL AND expires_at > ?'

/** One-time links: the owner's setup link and password resets. Only a hash is stored. */
export class OneTimeTokens {
  constructor(private readonly db: Db) {}

  issue(kind: Kind, userId: Id | null, ttlMs: number): string {
    const token = randomToken()
    this.db.insert('auth_tokens', { token_hash: sha256(token), kind, user_id: userId, created_at: nowIso(), expires_at: isoIn(ttlMs), used_at: null })
    return token
  }
  /** Null when the link was used, replaced, is too old or never existed. */
  find(kind: Kind, token: string): { userId: Id | null } | null {
    return this.db.one<{ userId: Id | null }>(`SELECT user_id AS userId FROM auth_tokens WHERE token_hash = ? AND kind = ? AND ${LIVE}`, sha256(token), kind, nowIso()) ?? null
  }
  /** Uses the link up. False when someone else was first. Call it in the transaction that does what the link is for. */
  use(kind: Kind, token: string): boolean {
    return this.db.run(`UPDATE auth_tokens SET used_at = ? WHERE token_hash = ? AND kind = ? AND ${LIVE}`, nowIso(), sha256(token), kind, nowIso()) === 1
  }
  /** Stops every open link of this kind, for one person or, for setup, for nobody in particular. */
  cancel(kind: Kind, userId: Id | null): void {
    this.db.run('UPDATE auth_tokens SET used_at = ? WHERE kind = ? AND user_id IS ? AND used_at IS NULL', nowIso(), kind, userId)
  }
  purgeExpired(): number {
    return this.db.run('DELETE FROM auth_tokens WHERE expires_at <= ?', nowIso())
  }
}
