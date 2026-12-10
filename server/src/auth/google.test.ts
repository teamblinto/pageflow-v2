import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authRoutes } from '.'
import { APP, call, cookieFrom, request, setup, tempDir, type TestContext } from '../../test/helpers'
import { createRequestContext, type AppEnv } from '../http/context'
import { safeNext, type Fetch } from './google'

const CLIENT = 'client.apps.googleusercontent.test'
let t: TestContext
let secrets: ReturnType<typeof tempDir>
/** What Google says about the person. Tests change single claims. */
let claims: Record<string, unknown>
let sent: URLSearchParams[]
let google: Fetch

beforeEach(() => {
  secrets = tempDir()
  const file = join(secrets.dir, 'secret')
  writeFileSync(file, 'client-secret')
  t = setup({
    env: { NODE_ENV: 'test', PAGEFLOW_RATE_LIMIT_SCALE: '1000', PAGEFLOW_GOOGLE_CLIENT_ID: CLIENT, PAGEFLOW_GOOGLE_CLIENT_SECRET_FILE: file },
    replace: { mailer: { send: () => Promise.resolve() } },
  })
  claims = {}
  sent = []
  google = (_url, init) => {
    sent.push(init.body as URLSearchParams)
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
    return Promise.resolve(Response.json({ id_token: `${part({ alg: 'RS256' })}.${part(claims)}.signature` }))
  }
  // The same app, with a Google that isn't on the network.
  const inner = t.app
  t.app = new Hono<AppEnv>()
    .use('/api/auth/google/*', async (c, next) => {
      c.set('rc', createRequestContext(t, c))
      await next()
    })
    .route('/', authRoutes(t, (url, init) => google(url, init)))
    .all('*', (c) => inner.fetch(c.req.raw, c.env))
})
afterEach(async () => {
  await t.cleanup()
  secrets.remove()
})

async function begin(query = '') {
  const res = await request(t, `${APP}/api/auth/google/start${query}`)
  expect(res.status).toBe(302)
  const url = new URL(res.headers.get('location')!)
  const seconds = Math.floor(Date.now() / 1000)
  claims = { iss: 'https://accounts.google.com', aud: CLIENT, azp: CLIENT, iat: seconds, exp: seconds + 3600, sub: 'g-max', email: 'Member@pageflow.test', email_verified: true, name: 'Max G', nonce: url.searchParams.get('nonce') }
  return { res, url, cookie: cookieFrom(res), state: url.searchParams.get('state')! }
}
async function finish(flow: { cookie: string; state: string }, query = `code=abc&state=${flow.state}`) {
  const res = await request(t, `${APP}/api/auth/google/callback?${query}`, { cookie: flow.cookie })
  const session = res.headers.getSetCookie().find((c) => c.startsWith(`${t.config.cookieName}=`))?.split(';')[0] ?? null
  return { to: res.headers.get('location')!.replace(APP, ''), session, res }
}
const sub = (userId: string) => t.db.one<{ google_sub: string | null }>('SELECT google_sub FROM users WHERE id = ?', userId)!.google_sub

describe('signing in with Google', () => {
  it('limits attempts by network, so a new IPv6 address each time doesn’t help', async () => {
    const take = vi.spyOn(t.limiter, 'take')
    for (const ip of ['2001:db8:1:2::1', '2001:db8:1:2:aaaa::1']) {
      const { cookie, state } = await begin()
      await request(t, `${APP}/api/auth/google/callback?code=abc&state=${state}`, { cookie, ip })
    }
    expect(new Set(take.mock.calls.map(([key]) => key).filter((key) => key.startsWith('google:')))).toEqual(new Set(['google:2001:db8:1:2']))
  })

  it('sends state, nonce and PKCE, and keeps the rest in a short-lived cookie', async () => {
    const { res, url, cookie, state } = await begin('?next=/projects/p1')
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: CLIENT, redirect_uri: `${APP}/api/auth/google/callback`, response_type: 'code', code_challenge_method: 'S256' })
    expect(res.headers.getSetCookie()[0]).toMatch(/^__Host-pageflow-google=[^;]+; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/)
    const { to, session, res: done } = await finish({ cookie, state })
    expect(to).toBe('/projects/p1')
    expect(await call(t, session, 'auth.me')).toMatchObject({ id: t.member.userId })
    expect(createHash('sha256').update(sent[0]!.get('code_verifier')!).digest('base64url')).toBe(url.searchParams.get('code_challenge'))
    expect(Object.fromEntries(sent[0]!)).toMatchObject({ code: 'abc', client_secret: 'client-secret' })
    expect(done.headers.getSetCookie().some((c) => c.startsWith('__Host-pageflow-google=;'))).toBe(true)
  })

  it('knows a member by verified address first, and by account from then on', async () => {
    await finish(await begin())
    expect(sub(t.member.userId)).toBe('g-max')
    const again = await begin()
    claims['email'] = 'new-address@pageflow.test'
    expect(await call(t, (await finish(again)).session, 'auth.me')).toMatchObject({ id: t.member.userId })
    // The address now belongs to another Google account.
    const other = await begin()
    claims['sub'] = 'g-other'
    expect(await finish(other)).toMatchObject({ to: '/sign-in?error=google_unknown', session: null })
    expect(sub(t.member.userId)).toBe('g-max')
  })

  it('refuses people who aren’t members, or aren’t any more', async () => {
    const stranger = await begin('?next=/forms')
    claims = { ...claims, sub: 'g-x', email: 'stranger@pageflow.test' }
    expect(await finish(stranger)).toMatchObject({ to: '/sign-in?error=google_unknown&next=%2Fforms', session: null })
    await finish(await begin())
    t.db.run("UPDATE users SET removed_at = '2020-01-01' WHERE id = ?", t.member.userId)
    expect(await finish(await begin())).toMatchObject({ to: '/sign-in?error=google_unknown', session: null })
  })

  it('works only in the browser that started, with its own state', async () => {
    const [mine, theirs] = [await begin(), await begin()]
    const expired = { to: '/sign-in?error=google_expired', session: null }
    expect(await finish({ cookie: '', state: theirs.state })).toMatchObject(expired)
    expect(await finish({ cookie: mine.cookie, state: theirs.state })).toMatchObject(expired)
    expect(await finish(mine, 'code=abc')).toMatchObject(expired)
    const [name, value] = mine.cookie.split('=') as [string, string]
    const forged = Buffer.from(JSON.stringify({ state: 'x', exp: Date.now() + 1e6 })).toString('base64url')
    expect(await finish({ cookie: `${name}=${forged}.${value.split('.')[1]}`, state: 'x' })).toMatchObject(expired)
    const late = t.signer.sign('google-sign-in', { state: 'x' }, -1).token
    expect(await finish({ cookie: `${name}=${late}`, state: 'x' })).toMatchObject(expired)
    expect(sent).toEqual([])
  })

  it.each([
    ['issuer', { iss: 'https://evil.test' }],
    ['audience', { aud: 'another-app', azp: undefined }],
    ['authorized party', { aud: [CLIENT, 'another-app'], azp: 'another-app' }],
    ['expiry', { exp: 1 }],
    ['nonce', { nonce: 'replayed' }],
    ['subject', { sub: '' }],
  ])('refuses an ID token with the wrong %s', async (_what, wrong) => {
    const flow = await begin()
    Object.assign(claims, wrong)
    expect(await finish(flow)).toMatchObject({ to: '/sign-in?error=google_failed', session: null })
  })

  it('explains an unverified address, a change of mind and a failure', async () => {
    const unverified = await begin()
    claims['email_verified'] = false
    expect((await finish(unverified)).to).toBe('/sign-in?error=google_unverified')
    expect(sub(t.member.userId)).toBeNull()
    const cancelled = await begin()
    expect((await finish(cancelled, `error=access_denied&state=${cancelled.state}`)).to).toBe('/sign-in?error=google_cancelled')
    for (const broken of [() => Promise.reject(new Error('offline')), () => Promise.resolve(Response.json({ error: 'invalid_client' }, { status: 401 })), () => Promise.resolve(new Response('<html>'))]) {
      google = broken
      expect(await finish(await begin())).toMatchObject({ to: '/sign-in?error=google_failed', session: null })
    }
  })

  it('doesn’t exist unless it is configured', async () => {
    expect(await call(t, null, 'auth.methods')).toEqual({ google: true })
    const plain = setup()
    expect(await call(plain, null, 'auth.methods')).toEqual({ google: false })
    for (const path of ['start', 'callback']) expect((await request(plain, `${APP}/api/auth/google/${path}`)).status).toBe(404)
    await plain.cleanup()
  })
})

describe('where it goes next', () => {
  const OUTSIDE = ['//evil.test', '/\\evil.test', '\\\\evil.test', 'https://evil.test', 'javascript:alert(1)', '/\t/evil.test', '/\n/evil.test', '/.//evil.test', '/x/..//evil.test', '/%2e//evil.test', 'evil.test', '', `/${'x'.repeat(5000)}`]
  it.each(OUTSIDE)('never leaves the app: %j', async (next) => {
    expect(safeNext(APP, next)).toBe('/')
    const { res } = await finish(await begin(`?next=${encodeURIComponent(next)}`))
    expect(res.headers.get('location')).toBe(`${APP}/`)
  })
  it('keeps a path with its search', () => {
    expect(safeNext(APP, '/open/landing?share=1&u=https://x.test//y#top')).toBe('/open/landing?share=1&u=https://x.test//y#top')
  })
})

describe('joining with Google', () => {
  const invite = async (email = 'new@pageflow.test') => (await call(t, t.owner, 'members.invite', email)).url.split('/').at(-1)!

  it('accepts an invite for the same address, once', async () => {
    const token = await invite()
    const flows = [await begin(`?invite=${token}`), await begin(`?invite=${token}`)]
    claims = { ...claims, sub: 'g-new', email: 'New@pageflow.test', name: 'Nora New' }
    const { to, session } = await finish(flows[1]!)
    expect(to).toBe('/')
    expect(await call(t, session, 'auth.me')).toMatchObject({ email: 'new@pageflow.test', name: 'Nora New', role: 'member', hasPassword: false })
    await expect(call(t, null, 'auth.getInvite', token)).rejects.toMatchObject({ code: 'not_found' })
    // Coming back with a used invite is just signing in.
    const again = await begin(`?invite=${token}`)
    claims = { ...claims, sub: 'g-new', email: 'new@pageflow.test' }
    expect(await call(t, (await finish(again)).session, 'auth.me')).toMatchObject({ email: 'new@pageflow.test' })
    expect(await call(t, t.owner, 'members.list')).toHaveLength(3)
  })

  it('refuses another address, also a member’s, and a revoked invite', async () => {
    const token = await invite()
    expect(await finish(await begin(`?invite=${token}`))).toMatchObject({ to: `/invite/${token}?error=google_email`, session: null })
    await call(t, t.owner, 'members.revokeInvite', (await call(t, t.owner, 'members.invites'))[0]!.id)
    const revoked = await begin(`?invite=${token}`)
    claims = { ...claims, sub: 'g-new', email: 'new@pageflow.test' }
    expect(await finish(revoked)).toMatchObject({ to: `/invite/${token}`, session: null })
  })
})
