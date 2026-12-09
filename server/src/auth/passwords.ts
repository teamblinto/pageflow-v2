import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { invalid } from '../http/errors'

/**
 * Ported from bitz: scrypt with 64 MiB, off the event loop. Stored as `scrypt$N$r$p$salt$key`,
 * so the cost can be raised later without breaking old passwords.
 */
const COST = { N: 1 << 16, r: 8, p: 1 }
const KEY_BYTES = 32
export const MIN_PASSWORD = 8
const MAX_PASSWORD = 1024

const derive = (password: string, salt: Buffer, cost: typeof COST) =>
  new Promise<Buffer>((resolve, reject) => {
    // The same password typed on another keyboard or system can arrive in another Unicode form.
    scrypt(password.normalize('NFKC'), salt, KEY_BYTES, { ...cost, maxmem: 256 * cost.N * cost.r }, (err, key) => (err ? reject(err) : resolve(key)))
  })
const encode = (salt: Buffer, key: Buffer) => ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$')

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  return encode(salt, await derive(password, salt, COST))
}

/** Nobody's password. Checking it costs the same as checking a real one. */
const NOBODY = encode(randomBytes(16), randomBytes(KEY_BYTES))

/** Without a stored hash it still does the work and then says no, so timing doesn't tell whether an account exists. */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const [scheme, n, r, p, salt, key] = (stored ?? NOBODY).split('$')
  if (scheme !== 'scrypt' || !salt || !key) return false
  const expected = Buffer.from(key, 'base64url')
  const actual = await derive(password, Buffer.from(salt, 'base64url'), { N: Number(n), r: Number(r), p: Number(p) })
  return stored !== null && actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function assertNewPassword(password: string, field = 'password'): void {
  if (password.length < MIN_PASSWORD) throw invalid({ [field]: `Use at least ${MIN_PASSWORD} characters.` })
  if (password.length > MAX_PASSWORD) throw invalid({ [field]: `Use at most ${MAX_PASSWORD} characters.` })
}
