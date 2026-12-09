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

/** Attempts in a fixed window. In memory, because there is one process. */
export class RateLimiter {
  readonly #hits = new Map<string, { count: number; resetAt: number }>()
  constructor(private readonly scale = 1) {}

  take(key: string, limit: number, windowMs = MINUTE): void {
    const now = Date.now()
    if (this.#hits.size > 20_000) for (const [k, v] of this.#hits) if (v.resetAt <= now) this.#hits.delete(k)
    let hit = this.#hits.get(key)
    if (!hit || hit.resetAt <= now) this.#hits.set(key, (hit = { count: 0, resetAt: now + windowMs }))
    if (++hit.count > limit * this.scale) throw new ApiError('rate_limited', 'Too many attempts. Wait a minute and try again.')
  }
}
/** Calls per minute: per member when signed in, otherwise per address. */
export const LIMITS: Record<Limit | 'member' | 'visitor', number> = { auth: 20, submit: 10, ai: 30, heavy: 20, member: 1200, visitor: 120 }
