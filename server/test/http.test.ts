import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RateLimiter } from '../src/http/security'
import type { Services } from '../src/services'
import { DAY } from '../src/util'
import { APP, PRIVATE, PUBLIC, call, cookieFor, cookieFrom, request, setup, type TestContext } from './helpers'

let t: TestContext
const auth = {
  me: (rc: { maybeActor: { name: string } | null }) => rc.maybeActor,
  signIn: (rc: { startSession: (id: string) => void }) => rc.startSession(t.member.userId),
  signOut: (rc: { endSession: () => void }) => rc.endSession(),
} as unknown as Services['auth']
const forms = {
  list: () => {
    throw new Error('SELECT secret FROM users failed')
  },
} as unknown as Services['forms']

beforeEach(() => {
  t = setup({ replace: { auth, forms } })
})
afterEach(() => t.cleanup())

const post = (url: string, o: Parameters<typeof request>[2] = {}) => request(t, url, { method: 'POST', body: '[]', ...o })

describe('hosts and origins', () => {
  it('refuses a host that isn’t ours, but answers the container’s health check', async () => {
    expect((await request(t, 'https://evil.test/')).status).toBe(421)
    expect((await request(t, `${APP}:8443/`)).status).toBe(421)
    const health = await request(t, 'http://127.0.0.1:4310/healthz')
    expect([health.status, await health.json()]).toEqual([200, { status: 'ok' }])
  })

  it('has no API on the page hosts', async () => {
    for (const host of [PUBLIC, PRIVATE]) {
      const res = await post(`${host}/api/rpc/auth.me`, { cookie: cookieFor(t, t.owner) })
      expect(res.status).toBe(404)
      expect(res.headers.getSetCookie()).toEqual([])
    }
  })

  it('refuses writes from another origin or from none', async () => {
    for (const origin of ['https://evil.test', PUBLIC, PRIVATE, 'null', '']) expect((await post(`${APP}/api/rpc/auth.me`, { headers: { origin } })).status, origin).toBe(403)
    expect((await post(`${APP}/api/rpc/auth.me`)).status).toBe(200)
  })

  it('sends a strict policy and never caches the API', async () => {
    const { headers } = await post(`${APP}/api/rpc/auth.me`)
    expect(headers.get('content-security-policy')).toContain("script-src 'self';")
    expect(headers.get('content-security-policy')).toContain(`frame-src ${PRIVATE}`)
    expect(headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(headers.get('cache-control')).toBe('no-store')
    expect(headers.get('x-content-type-options')).toBe('nosniff')
    expect(headers.get('referrer-policy')).toBe('no-referrer')
    expect(headers.get('strict-transport-security')).toBeTruthy()
  })
})

describe('sessions', () => {
  it('uses a __Host- cookie, a new token for every sign-in, and ends the old one', async () => {
    const before = cookieFor(t, t.owner)
    const res = await post(`${APP}/api/rpc/auth.signIn`, { cookie: before, body: JSON.stringify([{ email: 'a', password: 'b' }]) })
    expect(res.headers.getSetCookie()[0]).toMatch(/^__Host-pageflow=[\w-]{43}; Path=\/; Expires=.+; HttpOnly; Secure; SameSite=Lax$/)
    const after = cookieFrom(res)
    expect(after).not.toBe(before)
    expect(await call(t, before, 'auth.me')).toBeNull()
    expect(await call(t, after, 'auth.me')).toMatchObject({ name: 'Max Member' })
    await call(t, after, 'auth.signOut')
    expect(await call(t, after, 'auth.me')).toBeNull()
  })

  it('stores no token that could be used', () => {
    const token = cookieFor(t, t.owner).split('=')[1]!
    expect(JSON.stringify(t.db.all('SELECT * FROM sessions'))).not.toContain(token)
  })

  it('ends with idle time, with total time and with the member', () => {
    const { token, session } = t.sessions.create({ userId: t.member.userId, ip: '', userAgent: '', fresh: true })
    const set = (column: string, value: string) => t.db.run(`UPDATE sessions SET ${column} = ?`, value)
    const [past, future] = ['2020-01-01T00:00:00.000Z', session.expiresAt]
    for (const column of ['idle_expires_at', 'expires_at']) {
      set(column, past)
      expect(t.sessions.validate(token)).toBeNull()
      set(column, future)
      expect(t.sessions.validate(token)).not.toBeNull()
    }
    t.db.run('UPDATE users SET removed_at = ? WHERE id = ?', past, t.member.userId)
    expect(t.sessions.validate(token)).toBeNull()
  })
})

describe('errors and limits', () => {
  it('hides what went wrong inside', async () => {
    await expect(call(t, t.member, 'forms.list')).rejects.toMatchObject({ code: 'network', message: 'Something went wrong on our side. Try again.' })
  })

  it('refuses bodies that are too large or aren’t JSON', async () => {
    expect((await post(`${APP}/api/rpc/auth.me`, { body: '{' })).status).toBe(422)
    const big = await post(`${APP}/api/rpc/auth.me`, { body: JSON.stringify(['x'.repeat(1_100_000)]) })
    expect(await big.json()).toMatchObject({ error: { code: 'invalid', message: 'This is too large to send.' } })
  })

  it('says which text is too long', async () => {
    const draft = { title: 'Brief', description: '', submitLabel: 'x'.repeat(61), thanksMessage: '', fields: [{ id: 'a', type: 'short_text' as const, label: 'x'.repeat(501), help: '', required: false }] }
    await expect(call(t, t.member, 'forms.saveDraft', { formId: 'f', rev: 1, draft })).rejects.toMatchObject({
      code: 'invalid',
      message: expect.stringContaining('too long') as string,
      fields: { 'draft.submitLabel': 'Use at most 60 characters.', 'draft.fields.0.label': 'Use at most 500 characters.' },
    })
    await expect(call(t, null, 'publicForms.submit', { publicId: 'f', versionId: 'v', key: 'k', answers: { a: 'x'.repeat(20_001) }, trap: '' })).rejects.toMatchObject({
      code: 'invalid',
      fields: { 'answers.a': 'Use at most 20,000 characters.' },
    })
  })

  it('counts a whole IPv6 network as one address', async () => {
    const attempt = (ip: string) => post(`${APP}/api/rpc/auth.signIn`, { ip, body: JSON.stringify([{ email: 'a', password: 'b' }]) }).then((r) => r.status)
    for (let i = 0; i < 20; i++) expect(await attempt(`2001:db8:1:2::${i}`)).toBe(200)
    expect(await attempt('2001:db8:1:2:3:4:5:6')).toBe(429)
    expect(await attempt('2001:db8:1:3::1')).toBe(200)
  })

  it('stays fast and small however many addresses there are', () => {
    const limiter = new RateLimiter()
    const start = performance.now()
    for (let i = 0; i < 150_000; i++) limiter.take(`address ${i}`, 1, DAY)
    expect(performance.now() - start).toBeLessThan(2000)
    expect(() => limiter.take('address 149999', 1, DAY)).toThrow('Too many')
    // Forgotten to make room.
    limiter.take('address 0', 1, DAY)
  })

  it('slows down guessing per address and trusts only the proxy about addresses', async () => {
    const attempt = (ip: string, forwarded: string) =>
      post(`${APP}/api/rpc/auth.signIn`, { ip, headers: { 'x-forwarded-for': forwarded }, body: JSON.stringify([{ email: 'a', password: 'b' }]) }).then((r) => r.status)
    for (let i = 0; i < 20; i++) expect(await attempt('10.0.0.9', `1.1.1.${i}`)).toBe(200)
    expect(await attempt('10.0.0.9', '1.1.1.99')).toBe(429)
    expect(await attempt('10.0.0.10', '')).toBe(200)
  })
})
