import type { Id } from '@pageflow/shared'
import type { Db } from '../db'
import { DAY, MINUTE, isPast, randomToken, sha256 } from '../util'

/** Ported from bitz: 256-bit random tokens, of which only the hash is stored. */
export const IDLE_MS = 7 * DAY
export const ABSOLUTE_MS = 30 * DAY
export const REAUTH_MS = 10 * MINUTE
/** A busy tab doesn't write to the database on every request. */
const TOUCH_MS = MINUTE

export interface Session {
  idHash: string
  userId: Id
  expiresAt: string
  reauthAt: string | null
}
interface Row {
  id_hash: string
  user_id: Id
  last_seen_at: string
  idle_expires_at: string
  expires_at: string
  reauth_at: string | null
}
const iso = (ms: number) => new Date(ms).toISOString()
const toSession = (r: Row): Session => ({ idHash: r.id_hash, userId: r.user_id, expiresAt: r.expires_at, reauthAt: r.reauth_at })

export class Sessions {
  constructor(private readonly db: Db) {}

  /** Returns the token for the cookie. `fresh` means the person just proved who they are. */
  create(o: { userId: Id; ip: string; userAgent: string; fresh: boolean }): { token: string; session: Session } {
    const token = randomToken()
    const now = Date.now()
    const row = {
      id_hash: sha256(token),
      user_id: o.userId,
      created_at: iso(now),
      last_seen_at: iso(now),
      idle_expires_at: iso(now + IDLE_MS),
      expires_at: iso(now + ABSOLUTE_MS),
      reauth_at: o.fresh ? iso(now) : null,
      user_agent: o.userAgent.slice(0, 300),
      ip: o.ip.slice(0, 64),
    }
    this.db.insert('sessions', row)
    return { token, session: toSession(row) }
  }

  /** The live session behind a cookie, or null. Keeps it alive. */
  validate(token: string | undefined, ip = ''): Session | null {
    if (!token || token.length > 100) return null
    const row = this.#live(sha256(token))
    if (!row) return null
    const now = Date.now()
    if (now - Date.parse(row.last_seen_at) >= TOUCH_MS) {
      const idle = iso(Math.min(now + IDLE_MS, Date.parse(row.expires_at)))
      this.db.run('UPDATE sessions SET last_seen_at = ?, idle_expires_at = ?, ip = ? WHERE id_hash = ?', iso(now), idle, ip.slice(0, 64), row.id_hash)
      this.db.run('UPDATE users SET last_active_at = ? WHERE id = ?', iso(now), row.user_id)
    }
    return toSession(row)
  }
  isLive(idHash: string): boolean {
    return this.#live(idHash) !== null
  }
  #live(idHash: string): Row | null {
    const row = this.db.one<Row>('SELECT s.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND u.removed_at IS NULL', idHash)
    return row && !isPast(row.idle_expires_at) && !isPast(row.expires_at) ? row : null
  }

  confirmIdentity(idHash: string): void {
    this.db.run('UPDATE sessions SET reauth_at = ? WHERE id_hash = ?', iso(Date.now()), idHash)
  }
  recentlyConfirmed(session: Session): boolean {
    return session.reauthAt !== null && Date.parse(session.reauthAt) + REAUTH_MS > Date.now()
  }
  end(idHash: string): void {
    this.db.run('DELETE FROM sessions WHERE id_hash = ?', idHash)
  }
  /** Ends every session of a user except, when given, the one in use. Returns the ended ones. */
  endAll(userId: Id, except = ''): string[] {
    const ended = this.db.all<{ id_hash: string }>('SELECT id_hash FROM sessions WHERE user_id = ? AND id_hash <> ?', userId, except)
    this.db.run('DELETE FROM sessions WHERE user_id = ? AND id_hash <> ?', userId, except)
    return ended.map((r) => r.id_hash)
  }
  purgeExpired(): number {
    const now = iso(Date.now())
    return this.db.run('DELETE FROM sessions WHERE idle_expires_at <= ? OR expires_at <= ?', now, now)
  }
}
