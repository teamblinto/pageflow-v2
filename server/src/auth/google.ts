import { createHash } from 'node:crypto'
import { ApiError } from '@pageflow/shared'
import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { AppEnv } from '../http/context'
import { LIMITS, network } from '../http/security'
import { acceptInvite, openInvite } from '../members/invites'
import type { Services } from '../services'
import { MINUTE, errorText, randomToken, safeEqual } from '../util'
import type { UserRow } from './users'

/**
 * Sign in with Google: the OpenID Connect code flow with state, PKCE and nonce. Ported from bitz,
 * but what must survive the trip is in a signed cookie, so nobody can fill up memory with
 * started sign-ins and a restart doesn't break one.
 */
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const CALLBACK = '/api/auth/google/callback'
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com'])
const FLOW_MS = 10 * MINUTE
const PURPOSE = 'google-sign-in'
/** Longer addresses wouldn't fit in the cookie. */
const MAX_NEXT = 1500

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** `?error=` on the sign-in or invite page. */
export type GoogleProblem =
  /** No member has this Google account. */
  | 'google_unknown'
  /** The invite is for another address. */
  | 'google_email'
  | 'google_unverified'
  | 'google_cancelled'
  /** Took too long, or came back to another browser. */
  | 'google_expired'
  | 'google_failed'

class GoogleError extends Error {
  constructor(
    readonly problem: GoogleProblem,
    detail: string,
  ) {
    super(detail)
  }
}

interface Flow {
  state: string
  nonce: string
  verifier: string
  next: string
  invite: string | null
}
interface Identity {
  sub: string
  email: string
  name: string
}

/** A path inside the app, or `/`. Browsers read `//host`, `/\host` and `/<tab>/host` as another site. */
export function safeNext(origin: string, next: string | undefined): string {
  if (!next || !/^\/(?![/\\])/.test(next) || /[\\\p{Cc}]/u.test(next)) return '/'
  let url: URL
  try {
    url = new URL(next, origin)
  } catch {
    return '/'
  }
  const path = `${url.pathname}${url.search}${url.hash}`
  // `/.//host` becomes `//host` only now.
  return url.origin === origin && !path.startsWith('//') && path.length <= MAX_NEXT ? path : '/'
}

function claimsOf(jwt: string): Record<string, unknown> {
  try {
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as unknown
    if (claims && typeof claims === 'object') return claims as Record<string, unknown>
  } catch {
    // Reported below.
  }
  throw new GoogleError('google_failed', 'the ID token can’t be read')
}

/**
 * Who signed in. The ID token comes straight from Google over TLS, in exchange for our client
 * secret. OpenID Connect Core 3.1.3.7 (6) accepts that instead of a signature check.
 */
export function readIdToken(jwt: string, o: { clientId: string; nonce: string }): Identity {
  const { iss, aud, azp, exp, iat, nonce, sub, email, email_verified, name } = claimsOf(jwt)
  const now = Date.now() / 1000
  const audiences: unknown[] = Array.isArray(aud) ? aud : [aud]
  const refuse = (what: string) => new GoogleError('google_failed', `the ID token has the wrong ${what}`)
  if (typeof iss !== 'string' || !ISSUERS.has(iss)) throw refuse('issuer')
  if (!audiences.includes(o.clientId) || ((audiences.length > 1 || azp !== undefined) && azp !== o.clientId)) throw refuse('audience')
  if (typeof exp !== 'number' || exp <= now || typeof iat !== 'number' || iat > now + 300) throw refuse('time')
  if (typeof nonce !== 'string' || !safeEqual(nonce, o.nonce)) throw refuse('nonce')
  if (typeof sub !== 'string' || !sub || sub.length > 255) throw refuse('subject')
  if (email_verified !== true || typeof email !== 'string' || !email) throw new GoogleError('google_unverified', 'the email address isn’t verified')
  const address = email.trim().toLowerCase()
  return { sub, email: address, name: (typeof name === 'string' && name.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 80)) || address.split('@')[0]! }
}

/** Google's two redirects. They don't exist unless Google is configured. */
export function googleRoutes(s: Services, fetcher: Fetch): Hono<AppEnv> {
  const { config, db, users, log } = s
  const routes = new Hono<AppEnv>()
  if (!config.google) return routes
  const { clientId, clientSecret } = config.google
  const { origin } = config.app
  const redirectUri = origin + CALLBACK
  const cookieName = config.secureCookies ? '__Host-pageflow-google' : 'pageflow-google'
  // Lax, because the way back starts on Google's site.
  const cookie = { path: '/', secure: config.secureCookies, httpOnly: true, sameSite: 'Lax' } as const

  routes.get('/api/auth/google/start', (c) => {
    const invite = c.req.query('invite')
    const flow: Flow = {
      state: randomToken(),
      nonce: randomToken(),
      verifier: randomToken(),
      next: safeNext(origin, c.req.query('next')),
      invite: invite && /^[\w-]{1,200}$/.test(invite) ? invite : null,
    }
    setCookie(c, cookieName, s.signer.sign(PURPOSE, flow, FLOW_MS).token, { ...cookie, maxAge: FLOW_MS / 1000 })
    const query = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state: flow.state,
      nonce: flow.nonce,
      code_challenge: createHash('sha256').update(flow.verifier).digest('base64url'),
      code_challenge_method: 'S256',
      prompt: 'select_account',
    })
    return c.redirect(`${AUTH_URL}?${query}`)
  })

  async function identify(flow: Flow, code: string): Promise<Identity> {
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, code_verifier: flow.verifier })
    const res = await fetcher(TOKEN_URL, { method: 'POST', headers: { accept: 'application/json' }, body, redirect: 'error', signal: AbortSignal.timeout(15_000) }).catch((e: unknown) => {
      throw new GoogleError('google_failed', `Google can’t be reached: ${errorText(e)}`)
    })
    const answer = (await res.json().catch(() => null)) as { id_token?: unknown; error?: unknown } | null
    // Google's short error, such as `invalid_client`, tells the owner what is set up wrong.
    if (!res.ok || typeof answer?.id_token !== 'string') throw new GoogleError('google_failed', `Google answered ${res.status} ${typeof answer?.error === 'string' ? answer.error.slice(0, 60) : ''}`.trim())
    return readIdToken(answer.id_token, { clientId, nonce: flow.nonce })
  }

  /** By Google account, or by address the first time. An address that Google has given to someone else doesn't count. */
  function member(identity: Identity): UserRow | null {
    const linked = db.one<UserRow>('SELECT * FROM users WHERE google_sub = ? AND removed_at IS NULL', identity.sub)
    if (linked) return linked
    const user = users.byEmail(identity.email)
    if (!user || user.google_sub !== null) return null
    db.run('UPDATE users SET google_sub = ? WHERE id = ?', identity.sub, user.id)
    return user
  }
  /** The address an invite is for, or null when it can't be used any more. */
  function invited(token: string): string | null {
    try {
      return openInvite(db, token).email
    } catch (e) {
      if (e instanceof ApiError) return null
      throw e
    }
  }
  const signIn = ({ invite }: Flow, identity: Identity): UserRow | null =>
    db.tx(() => {
      const address = invite && invited(invite)
      if (address && address !== identity.email) throw new GoogleError('google_email', 'the invite is for another address')
      return member(identity) ?? (invite && address ? acceptInvite(s, invite, { name: identity.name, googleSub: identity.sub }) : null)
    })

  const back = (c: Context<AppEnv>, flow: Flow | null, problem: GoogleProblem) => {
    if (flow?.invite) return c.redirect(`${origin}/invite/${flow.invite}?error=${problem}`)
    const query = new URLSearchParams({ error: problem, ...(flow && flow.next !== '/' ? { next: flow.next } : {}) })
    return c.redirect(`${origin}/sign-in?${query}`)
  }

  routes.get(CALLBACK, async (c) => {
    const rc = c.get('rc')
    const { state = '', code, error } = c.req.query()
    const flow = s.signer.verify<Flow>(PURPOSE, getCookie(c, cookieName) ?? '')
    deleteCookie(c, cookieName, cookie)
    // Only the browser that started can finish, or someone could be signed in to another person's account.
    if (!flow || !safeEqual(state, flow.state)) return back(c, null, 'google_expired')
    if (error === 'access_denied') return back(c, flow, 'google_cancelled')
    try {
      s.limiter.take(`google:${network(rc.ip)}`, LIMITS.auth)
      if (!code) throw new GoogleError('google_failed', 'Google sent no code')
      const user = signIn(flow, await identify(flow, code))
      // The invite page says by itself why an invite can't be used.
      if (!user) return flow.invite ? c.redirect(`${origin}/invite/${flow.invite}`) : back(c, flow, 'google_unknown')
      rc.startSession(user.id)
      return c.redirect(origin + flow.next)
    } catch (e) {
      if (e instanceof ApiError) return back(c, flow, 'google_failed')
      if (!(e instanceof GoogleError)) throw e
      log.warn('Google sign-in failed', { problem: e.problem, detail: e.message })
      return back(c, flow, e.problem)
    }
  })
  return routes
}
