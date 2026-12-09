import { ApiError, type Id } from '@pageflow/shared'
import type { Core } from '../services'
import { HOUR, MINUTE } from '../util'

const WINDOW_MS = 15 * MINUTE
const PER_ADDRESS = 10
const PER_ACCOUNT = 50
const RESETS_PER_HOUR = 5

/** One home or server usually has a whole IPv6 /64, so all of it counts as one address. */
export function network(ip: string): string {
  return ip.includes(':') ? [...ip.split('::')[0]!.split(':'), '0', '0', '0'].slice(0, 4).join(':') : ip
}

/**
 * Slows down guessing at one account, on top of the limit per address in `rpc.ts`.
 *
 * A plain limit per account would let a stranger lock a member out. So each address first has
 * its own small allowance, and one that is used up takes nothing from the shared one. Filling the
 * shared one takes many addresses, again every 15 minutes, and even then it doesn't count where the
 * member is already signed in, nor for Google or an emailed reset link.
 */
export class Throttle {
  constructor(private readonly s: Pick<Core, 'db' | 'limiter'>) {}

  /** `email` is counted whether or not it belongs to a member, so the limit doesn't reveal accounts. */
  signIn(ip: string, email: string, userId: Id | null): void {
    const key = email.trim().toLowerCase()
    const within =
      this.#take(`sign-in:${network(ip)}:${key}`, PER_ADDRESS, WINDOW_MS) &&
      ((userId !== null && this.#knows(userId, ip)) || this.#take(`sign-in:${key}`, PER_ACCOUNT, WINDOW_MS))
    if (!within) throw new ApiError('rate_limited', 'Too many attempts for this email. Wait 15 minutes, or reset your password.')
  }
  /** For a signed-in member typing their password again, in case it isn't them. */
  confirm(userId: Id): void {
    if (!this.#take(`confirm:${userId}`, PER_ADDRESS, WINDOW_MS)) throw new ApiError('rate_limited', 'Too many attempts. Wait 15 minutes and try again.')
  }
  /** Past the limit nothing is sent, but the answer is the same. */
  allowsReset(email: string): boolean {
    return this.#take(`reset:${email}`, RESETS_PER_HOUR, HOUR)
  }

  #knows(userId: Id, ip: string): boolean {
    return this.s.db.one('SELECT 1 FROM sessions WHERE user_id = ? AND ip = ?', userId, ip) !== undefined
  }
  #take(key: string, limit: number, windowMs: number): boolean {
    try {
      this.s.limiter.take(key, limit, windowMs)
      return true
    } catch (e) {
      if (e instanceof ApiError && e.code === 'rate_limited') return false
      throw e
    }
  }
}
