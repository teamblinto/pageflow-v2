import type { Limit } from '@pageflow/shared/rpc'
import { ApiError } from '@pageflow/shared'
import type { Context, MiddlewareHandler } from 'hono'
import type { Config } from '../config'
import { MINUTE } from '../util'
import type { AppEnv } from './context'

export type SiteName = 'app' | 'public' | 'private'

/** Which origin a Host header belongs to. Anything unknown is refused, which also stops DNS rebinding. */
export function siteOf(config: Config, host: string | undefined): SiteName | null {
  const value = host?.toLowerCase()
  return (['app', 'public', 'private'] as const).find((name) => config[name].host === value) ?? null
}

const SAFE = new Set(['GET', 'HEAD'])
/** Every write must come from our own page. There is no CORS. */
export const originCheck = (config: Config): MiddlewareHandler<AppEnv> => async (c, next) => {
  if (!SAFE.has(c.req.method) && c.req.header('origin') !== config.app.origin) throw new ApiError('forbidden', 'This request came from another site.')
  await next()
}

export function appCsp(config: Config): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${config.app.origin.replace(/^http/, 'ws')}`,
    // Pages and previews run only on the private page host, in a sandboxed frame.
    `frame-src ${config.private.origin}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

const plainIp = (ip: string) => ip.replace(/^::ffff:/, '')
/** X-Forwarded-For counts only when the trusted proxy sent it. Its last entry is the one the proxy added. */
export function forwardedIp(config: Config, peer: string | undefined, forwarded: string | undefined): string {
  const direct = plainIp(peer ?? '')
  const last = forwarded?.split(',').at(-1)?.trim()
  return (config.trustedProxy && direct === config.trustedProxy && last ? plainIp(last) : direct) || 'unknown'
}
export const clientIp = (config: Config, c: Context<AppEnv>): string => forwardedIp(config, c.env?.incoming?.socket.remoteAddress, c.req.header('x-forwarded-for'))

/** What limits count instead of an address. One home or server usually has a whole IPv6 /64. */
export function network(ip: string): string {
  return ip.includes(':') ? [...ip.split('::')[0]!.split(':'), '0', '0', '0'].slice(0, 4).join(':') : ip
}

const MAX_KEYS = 50_000
/** Attempts, or any other amount, in a fixed window. In memory, because there is one process. */
export class RateLimiter {
  readonly #hits = new Map<string, { count: number; resetAt: number }>()
  constructor(private readonly scale = 1) {}

  take(key: string, limit: number, windowMs = MINUTE, { amount = 1, refusal = 'Too many attempts. Wait a minute and try again.' } = {}): void {
    const now = Date.now()
    let hit = this.#hits.get(key)
    if (!hit || hit.resetAt <= now) {
      // Also moves it behind the older ones.
      this.#hits.delete(key)
      if (this.#hits.size >= MAX_KEYS) this.#makeRoom(now)
      this.#hits.set(key, (hit = { count: 0, resetAt: now + windowMs }))
    }
    if (hit.count + amount > limit * this.scale) throw new ApiError('rate_limited', refusal)
    hit.count += amount
  }
  /** Strangers decide how many keys there are. When nothing has ended, the oldest go, and enough of them that this stays rare. */
  #makeRoom(now: number): void {
    for (const [key, hit] of this.#hits) if (hit.resetAt <= now) this.#hits.delete(key)
    for (const key of this.#hits.keys()) {
      if (this.#hits.size <= MAX_KEYS * 0.9) break
      this.#hits.delete(key)
    }
  }
}
/** Calls per minute: per member when signed in, otherwise per address. */
export const LIMITS: Record<Limit | 'member' | 'visitor', number> = { auth: 20, submit: 10, ai: 30, heavy: 20, member: 1200, visitor: 120 }
