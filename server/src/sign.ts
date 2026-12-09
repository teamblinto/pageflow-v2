import { createHmac, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { safeEqual } from './util'

/**
 * Signs short-lived claims that travel in an address, such as a preview. `purpose` is
 * part of the signature, so a token made for one thing can't be used for another.
 */
export class Signer {
  constructor(private readonly key: Buffer) {}

  sign(purpose: string, claims: object, ttlMs: number): { token: string; expiresAt: string } {
    const exp = Date.now() + ttlMs
    const body = Buffer.from(JSON.stringify({ ...claims, exp })).toString('base64url')
    return { token: `${body}.${this.#mac(purpose, body)}`, expiresAt: new Date(exp).toISOString() }
  }
  /** The claims, or null when the token is forged, expired or made for something else. */
  verify<T extends object>(purpose: string, token: string): T | null {
    const [body, mac, ...rest] = token.split('.')
    if (!body || !mac || rest.length > 0 || !safeEqual(mac, this.#mac(purpose, body))) return null
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & { exp: number }
    return claims.exp > Date.now() ? claims : null
  }
  #mac(purpose: string, body: string): string {
    return createHmac('sha256', this.key).update(`${purpose}\n${body}`).digest('base64url')
  }
}

/** Reads the signing key, creating it on first start. It stays out of the database and backups. */
export function loadSigner(path: string): Signer {
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(path, randomBytes(32), { mode: 0o600, flag: 'wx' })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  const key = readFileSync(path)
  if (key.length !== 32) throw new Error(`The signing key at ${path} is damaged. Delete it and start again; open previews will need a reload.`)
  return new Signer(key)
}
