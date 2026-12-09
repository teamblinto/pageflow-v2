import type { ApiError } from '@pageflow/shared'
import type { RpcArgs, RpcMethod } from '@pageflow/shared/rpc'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP, call, cookieFor, cookieFrom, request, setup, type TestContext } from '../../test/helpers'
import type { BusEvent } from '../bus'
import type { Mailer, Services } from '../services'
import { HOUR, isoIn } from '../util'
import { hashPassword, verifyPassword } from './passwords'
import { network } from '../http/security'
import { Throttle } from './throttle'
import { OneTimeTokens } from './tokens'

type Mail = Parameters<Mailer['send']>[0]
let t: TestContext
let mails: Mail[]
let events: BusEvent[]
let mailer: Mailer['send']
const addSamples = vi.fn<(ownerId: string) => number>()
const OLD = 'old password'
const oldHash = await hashPassword(OLD)

function start(env: Record<string, string> = { NODE_ENV: 'test', PAGEFLOW_RATE_LIMIT_SCALE: '1000' }) {
  t = setup({ env, replace: { mailer: { send: (mail) => mailer(mail) }, templates: { addSamples } as unknown as Services['templates'] } })
  t.db.run('UPDATE users SET password_hash = ?', oldHash)
  t.bus.on((event) => events.push(event))
}
beforeEach(() => {
  mails = []
  events = []
  mailer = (mail) => Promise.resolve(void mails.push(mail))
  addSamples.mockReset().mockReturnValue(3)
  start()
})
afterEach(() => t.cleanup())

/** Calls as a visitor and returns the cookie of the new session. */
async function signingIn<M extends RpcMethod>(method: M, ...args: RpcArgs<M>): Promise<string> {
  const res = await request(t, `${APP}/api/rpc/${method}`, { method: 'POST', body: JSON.stringify(args) })
  expect(res.status, await res.clone().text()).toBe(200)
  return cookieFrom(res)
}
const codes = (results: PromiseSettledResult<unknown>[]) => results.map((r) => (r.status === 'fulfilled' ? 'ok' : (r.reason as ApiError).code)).sort()
const lastPart = (url: string) => url.split('/').at(-1)!
const tokenIn = (mail: Mail) => /\/reset-password\/([\w-]+)/.exec(mail.text)![1]!
async function resetToken(): Promise<string> {
  const count = mails.length
  await call(t, null, 'auth.requestPasswordReset', 'member@pageflow.test')
  await expect.poll(() => mails.length).toBe(count + 1)
  return tokenIn(mails.at(-1)!)
}
const everything = () => {
  const tables = t.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
  return JSON.stringify(tables.map(({ name }) => t.db.all(`SELECT * FROM ${name}`)))
}

describe('the setup link', () => {
  const owner = (token: string) => ({ token, workspaceName: ' Fieldnote ', name: 'Maya', email: 'Maya@Fieldnote.test', password: 'long enough' })
  beforeEach(() => {
    t.db.run("UPDATE users SET removed_at = '2020-01-01'")
  })

  it('creates the owner and the workspace, and signs in', async () => {
    const url = t.auth.setupLink()!
    expect(url).toMatch(/^https:\/\/pageflow\.test\/setup\/[\w-]{43}$/)
    expect(everything()).not.toContain(lastPart(url))
    expect(await call(t, null, 'auth.checkSetupToken', lastPart(url))).toEqual({ workspaceName: 'Pageflow' })
    const cookie = await signingIn('auth.createOwner', owner(lastPart(url)))
    const me = await call(t, cookie, 'auth.me')
    expect(me).toMatchObject({ name: 'Maya', email: 'maya@fieldnote.test', role: 'owner', hasPassword: true })
    expect(await call(t, cookie, 'workspace.get')).toMatchObject({ name: 'Fieldnote' })
    expect(addSamples).toHaveBeenCalledExactlyOnceWith(me!.id)
    expect(t.auth.setupLink()).toBeNull()
    await expect(call(t, null, 'auth.checkSetupToken', lastPart(url))).rejects.toMatchObject({ code: 'expired' })
    await expect(call(t, null, 'auth.createOwner', owner(lastPart(url)))).rejects.toMatchObject({ code: 'expired' })
  })

  it('works once, even for two people at the same moment', async () => {
    const token = lastPart(t.auth.setupLink()!)
    const results = await Promise.allSettled([1, 2].map((n) => call(t, null, 'auth.createOwner', { ...owner(token), email: `${n}@x.test` })))
    expect(codes(results)).toEqual(['expired', 'ok'])
    expect(t.db.one("SELECT count(*) AS n FROM users WHERE role = 'owner' AND removed_at IS NULL")).toEqual({ n: 1 })
  })

  it('stops working when replaced, after 24 hours, and for anything made up', async () => {
    const first = lastPart(t.auth.setupLink()!)
    const second = lastPart(t.auth.setupLink()!)
    await expect(call(t, null, 'auth.checkSetupToken', first)).rejects.toMatchObject({ code: 'expired' })
    await call(t, null, 'auth.checkSetupToken', second)
    expect(t.db.one<{ at: string }>('SELECT expires_at AS at FROM auth_tokens WHERE used_at IS NULL')!.at < isoIn(24 * HOUR + 1000)).toBe(true)
    t.db.run('UPDATE auth_tokens SET expires_at = ?', isoIn(-1))
    for (const token of [second, 'made-up']) await expect(call(t, null, 'auth.createOwner', owner(token))).rejects.toMatchObject({ code: 'expired' })
  })

  it('still works after a mistake or a failure halfway', async () => {
    const token = lastPart(t.auth.setupLink()!)
    for (const [field, value] of [['workspaceName', ' '], ['name', ''], ['email', 'maya'], ['password', 'short']] as const)
      await expect(call(t, null, 'auth.createOwner', { ...owner(token), [field]: value })).rejects.toMatchObject({ code: 'invalid', fields: { [field]: expect.any(String) as string } })
    addSamples.mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    await expect(call(t, null, 'auth.createOwner', owner(token))).rejects.toMatchObject({ code: 'network' })
    expect(t.users.owner()).toBeUndefined()
    await call(t, null, 'auth.createOwner', owner(token))
  })
})

describe('signing in', () => {
  it('doesn’t reveal whether an account exists', async () => {
    const google = t.users.create({ email: 'google@pageflow.test', name: 'G', role: 'member', googleSub: 'g1' })
    const answers = await Promise.all(
      ['member@pageflow.test', 'nobody@pageflow.test', google.email].map((email) => call(t, null, 'auth.signIn', { email, password: 'wrong password' }).catch((e: ApiError) => ({ code: e.code, message: e.message, fields: e.fields }))),
    )
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1)
    expect(answers[0]).toEqual({ code: 'invalid', message: 'That email and password don’t match.', fields: {} })
    // No stored password is still a full scrypt, never an early answer.
    const time = async (stored: string | null) => {
      const from = performance.now()
      expect(await verifyPassword('wrong password', stored)).toBe(false)
      return performance.now() - from
    }
    await time(oldHash)
    expect(await time(null)).toBeGreaterThan((await time(oldHash)) / 5)
  })

  it('accepts the address in any case, and refuses someone who was removed', async () => {
    const cookie = await signingIn('auth.signIn', { email: ' Member@Pageflow.test ', password: OLD })
    expect(await call(t, cookie, 'auth.me')).toMatchObject({ id: t.member.userId })
    t.db.run('UPDATE users SET removed_at = ? WHERE id = ?', isoIn(0), t.member.userId)
    await expect(call(t, null, 'auth.signIn', { email: 'member@pageflow.test', password: OLD })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('refuses an old password that is replaced while it is being checked', async () => {
    const attempt = call(t, null, 'auth.signIn', { email: 'member@pageflow.test', password: OLD })
    setTimeout(() => t.db.run('UPDATE users SET password_hash = NULL'), 5)
    await expect(attempt).rejects.toMatchObject({ code: 'invalid' })
  })

  it('signs out with or without a session', async () => {
    const cookie = cookieFor(t, t.member)
    await call(t, cookie, 'auth.signOut')
    expect(await call(t, cookie, 'auth.me')).toBeNull()
    expect(events).toContainEqual(expect.objectContaining({ kind: 'end' }))
    expect(await call(t, null, 'auth.signOut')).toBeNull()
  })

  it('confirms only the session in use, for a while', async () => {
    const [here, elsewhere] = [cookieFor(t, t.owner, { fresh: false }), cookieFor(t, t.owner, { fresh: false })]
    const confirmed = (cookie: string) => t.sessions.recentlyConfirmed(t.sessions.validate(cookie.split('=')[1])!)
    await expect(call(t, here, 'auth.reauthenticate', 'wrong')).rejects.toMatchObject({ fields: { password: 'That isn’t your password.' } })
    expect(confirmed(here)).toBe(false)
    await call(t, here, 'auth.reauthenticate', OLD)
    expect([confirmed(here), confirmed(elsewhere)]).toEqual([true, false])
  })
})

describe('guessing at one account', () => {
  const attempts = (throttle: Throttle, ip: string, n: number, userId: string | null = null) => {
    let allowed = 0
    for (let i = 0; i < n; i++)
      try {
        throttle.signIn(ip, 'member@pageflow.test', userId)
        allowed++
      } catch {
        // Counted by what got through.
      }
    return allowed
  }
  beforeEach(async () => {
    await t.cleanup()
    start({})
  })

  it('is limited per address, and one address can’t lock the member out', () => {
    const throttle = new Throttle(t)
    expect(attempts(throttle, '1.1.1.1', 1000)).toBe(10)
    expect(attempts(throttle, '2.2.2.2', 1)).toBe(1)
  })

  it('is limited over all addresses, except where the member is signed in', () => {
    const throttle = new Throttle(t)
    let total = 0
    for (let i = 0; i < 20; i++) total += attempts(throttle, `1.1.1.${i}`, 10, t.member.userId)
    expect(total).toBe(50)
    t.sessions.create({ userId: t.member.userId, ip: '9.9.9.9', userAgent: '', fresh: true })
    expect(attempts(throttle, '9.9.9.9', 20, t.member.userId)).toBe(10)
  })

  it('counts an IPv6 network as one address', () => {
    expect(network('2001:db8:1:2:3:4:5:6')).toBe(network('2001:db8:1:2::9'))
    expect(network('2001:db8::1')).toBe(network('2001:db8::2'))
    expect(network('2001:db8:1:2::1')).not.toBe(network('2001:db8:1:3::1'))
    expect(network('10.0.0.1')).toBe('10.0.0.1')
  })

  it('gets the same answer for an address nobody has', async () => {
    const answers = async (email: string, ip: string) => {
      const all: unknown[] = []
      for (let i = 0; i < 11; i++) all.push(await (await request(t, `${APP}/api/rpc/auth.signIn`, { method: 'POST', ip, body: JSON.stringify([{ email, password: 'wrong' }]) })).json())
      return all
    }
    const known = await answers('member@pageflow.test', '3.3.3.3')
    expect(known.map((a) => (a as { error: { code: string } }).error.code)).toEqual([...Array<string>(10).fill('invalid'), 'rate_limited'])
    expect(await answers('nobody@pageflow.test', '4.4.4.4')).toEqual(known)
  })
})

describe('resetting a password', () => {
  it('answers the same for everyone and doesn’t wait for the email', async () => {
    mailer = (mail) => {
      mails.push(mail)
      return new Promise(() => undefined)
    }
    for (const email of ['nobody@pageflow.test', 'not an address', ' MEMBER@pageflow.test ']) expect(await call(t, null, 'auth.requestPasswordReset', email)).toBeNull()
    await expect.poll(() => mails.length).toBe(1)
    expect(mails[0]).toMatchObject({ to: 'member@pageflow.test' })
    expect(mails[0]!.html).toContain(`${APP}/reset-password/${tokenIn(mails[0]!)}`)
  })

  it('sends a few emails per hour to one address, without saying so', async () => {
    await t.cleanup()
    start({})
    for (let i = 0; i < 12; i++) expect(await call(t, null, 'auth.requestPasswordReset', 'member@pageflow.test')).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(mails).toHaveLength(5)
    // None cancels another, so a stranger asking for links can't get in the way.
    for (const mail of mails) expect(await call(t, null, 'auth.checkResetToken', tokenIn(mail))).toEqual({ email: 'member@pageflow.test' })
  })

  it('changes the password once, ends every other session and link, and signs in', async () => {
    const [first, second] = [await resetToken(), await resetToken()]
    expect(everything()).not.toContain(first)
    const old = t.sessions.create({ userId: t.member.userId, ip: '', userAgent: '', fresh: true })
    const others = cookieFor(t, t.owner)
    await expect(call(t, null, 'auth.resetPassword', { token: first, password: 'short' })).rejects.toMatchObject({ code: 'invalid', fields: { password: 'Use at least 8 characters.' } })
    const cookie = await signingIn('auth.resetPassword', { token: first, password: 'new password' })
    expect(await call(t, cookie, 'auth.me')).toMatchObject({ id: t.member.userId })
    expect(t.sessions.isLive(old.session.idHash)).toBe(false)
    expect(events).toContainEqual({ kind: 'end', session: old.session.idHash })
    expect(await call(t, others, 'auth.me')).toMatchObject({ id: t.owner.userId })
    for (const token of [first, second]) {
      await expect(call(t, null, 'auth.checkResetToken', token)).rejects.toMatchObject({ code: 'expired' })
      await expect(call(t, null, 'auth.resetPassword', { token, password: 'third password' })).rejects.toMatchObject({ code: 'expired' })
    }
    await expect(call(t, null, 'auth.signIn', { email: 'member@pageflow.test', password: OLD })).rejects.toMatchObject({ code: 'invalid' })
    await call(t, null, 'auth.signIn', { email: 'member@pageflow.test', password: 'new password' })
  })

  it('works once when used twice at the same moment', async () => {
    const token = await resetToken()
    expect(codes(await Promise.allSettled(['first password', 'other password'].map((password) => call(t, null, 'auth.resetPassword', { token, password }))))).toEqual(['expired', 'ok'])
  })

  it('expires after an hour, and a setup link is no reset link', async () => {
    const token = await resetToken()
    const { at } = t.db.one<{ at: string }>('SELECT expires_at AS at FROM auth_tokens')!
    expect(Math.abs(Date.parse(at) - Date.now() - HOUR)).toBeLessThan(10_000)
    const setupToken = new OneTimeTokens(t.db).issue('setup', null, HOUR)
    await expect(call(t, null, 'auth.checkResetToken', setupToken)).rejects.toMatchObject({ code: 'expired' })
    t.db.run('UPDATE auth_tokens SET expires_at = ?', isoIn(-1))
    await expect(call(t, null, 'auth.checkResetToken', token)).rejects.toMatchObject({ code: 'expired' })
    expect(new OneTimeTokens(t.db).purgeExpired()).toBe(2)
  })
})

describe('the profile', () => {
  it('changes the name', async () => {
    expect(await call(t, t.member, 'auth.updateProfile', { name: '  Max\r\nBcc: x  ' })).toMatchObject({ name: 'Max Bcc: x' })
    await expect(call(t, t.member, 'auth.updateProfile', { name: ' ' })).rejects.toMatchObject({ fields: { name: 'Enter your name.' } })
    expect(events).toContainEqual({ kind: 'change', topic: 'session', id: null, to: t.member.userId })
  })

  it('changes the password, keeps this session and ends the others and open reset links', async () => {
    const reset = await resetToken()
    const [here, elsewhere] = [cookieFor(t, t.member), cookieFor(t, t.member)]
    await expect(call(t, here, 'auth.changePassword', { current: 'wrong', next: 'new password' })).rejects.toMatchObject({ fields: { current: 'That isn’t your current password.' } })
    await expect(call(t, here, 'auth.changePassword', { current: OLD, next: 'short' })).rejects.toMatchObject({ fields: { next: 'Use at least 8 characters.' } })
    expect(await call(t, elsewhere, 'auth.me')).not.toBeNull()
    await call(t, here, 'auth.changePassword', { current: OLD, next: 'new password' })
    expect(await call(t, here, 'auth.me')).toMatchObject({ id: t.member.userId })
    expect(await call(t, elsewhere, 'auth.me')).toBeNull()
    expect(events.filter((e) => e.kind === 'end')).toHaveLength(1)
    await expect(call(t, null, 'auth.checkResetToken', reset)).rejects.toMatchObject({ code: 'expired' })
    await call(t, null, 'auth.signIn', { email: 'member@pageflow.test', password: 'new password' })
  })

  it('adds a first password only just after signing in', async () => {
    t.db.run('UPDATE users SET password_hash = NULL WHERE id = ?', t.member.userId)
    const add = (fresh: boolean) => call(t, cookieFor(t, t.member, { fresh }), 'auth.changePassword', { current: '', next: 'new password' })
    await expect(add(false)).rejects.toMatchObject({ code: 'reauth_required' })
    await add(true)
    expect(await call(t, t.member, 'auth.me')).toMatchObject({ hasPassword: true })
  })
})
