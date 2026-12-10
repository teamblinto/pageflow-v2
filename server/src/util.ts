import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/** `prj_` + 16 url-safe characters (96 bits). */
export const newId = (prefix: string): string => `${prefix}_${randomBytes(12).toString('base64url').replaceAll('-', 'x')}`
/** A 256-bit random token, base64url. Only its hash is ever stored. */
export const randomToken = (): string => randomBytes(32).toString('base64url')
export const sha256 = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')
export const nowIso = (): string => new Date().toISOString()
export const isoIn = (ms: number): string => new Date(Date.now() + ms).toISOString()
export const isPast = (iso: string): boolean => Date.parse(iso) <= Date.now()
export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
/** `2026-12-07T22:15:00.123Z` → `20261207T221500Z`: sortable and safe in file names. */
export const fileStamp = (d = new Date()): string => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
