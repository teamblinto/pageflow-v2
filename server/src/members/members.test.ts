import type { ApiError } from '@pageflow/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PRIVATE, PUBLIC, call, cookieFor, setup, type TestContext } from '../../test/helpers'
import { OneTimeTokens } from '../auth/tokens'
import type { BusEvent } from '../bus'
import { createLogger } from '../log'
import type { Mailer, Services } from '../services'
import { DAY, HOUR, isoIn } from '../util'
import { workspaceSettings } from './settings'

let t: TestContext
let events: BusEvent[]
const send = vi.fn<Mailer['send']>()
const stopRuns = vi.fn<Services['threads']['stopRuns']>()

beforeEach(() => {
  send.mockReset().mockResolvedValue()
  stopRuns.mockReset()
  t = setup({ env: { NODE_ENV: 'test', PAGEFLOW_RATE_LIMIT_SCALE: '1000' }, replace: { mailer: { send }, threads: { stopRuns } as unknown as Services['threads'] } })
  events = []
  t.bus.on((event) => events.push(event))
})
afterEach(() => t.cleanup())

const tokenOf = (url: string) => url.split('/').at(-1)!
const invite = async (email = 'new@pageflow.test') => {
  const created = await call(t, t.owner, 'members.invite', email)
  return { ...created, token: tokenOf(created.url) }
}
const accept = (token: string) => call(t, null, 'auth.acceptInvite', { token, name: 'Nora', password: 'long enough' })

describe('invites', () => {
  it('let exactly the invited address join, once', async () => {
    const { invite: created, url, token } = await invite(' New@Pageflow.test ')
    expect(url).toMatch(/^https:\/\/pageflow\.test\/invite\/[\w-]{43}$/)
    expect(created).toMatchObject({ email: 'new@pageflow.test', status: 'pending', invitedBy: t.owner.userId })
    expect(Math.abs(Date.parse(created.expiresAt) - Date.now() - 7 * DAY)).toBeLessThan(10_000)
    expect(await call(t, null, 'auth.getInvite', token)).toEqual({ email: 'new@pageflow.test', workspaceName: 'Pageflow', workspaceLogo: null, invitedByName: 'Olive Owner', expiresAt: created.expiresAt })
    await expect(call(t, null, 'auth.acceptInvite', { token, name: ' ', password: 'long enough' })).rejects.toMatchObject({ fields: { name: 'Enter your name.' } })
    await expect(call(t, null, 'auth.acceptInvite', { token, name: 'Nora', password: 'short' })).rejects.toMatchObject({ fields: { password: 'Use at least 8 characters.' } })
    expect(await accept(token)).toMatchObject({ email: 'new@pageflow.test', role: 'member' })
    await expect(accept(token)).rejects.toMatchObject({ code: 'not_found' })
    expect(await call(t, t.owner, 'members.invites')).toEqual([])
  })

  it('work once for two people at the same moment', async () => {
    const { token } = await invite()
    const results = await Promise.allSettled([accept(token), accept(token)])
    expect(results.map((r) => (r.status === 'fulfilled' ? 'ok' : (r.reason as ApiError).code)).sort()).toEqual(['not_found', 'ok'])
    expect(await call(t, t.owner, 'members.list')).toHaveLength(3)
  })

  it('are emailed, and only a hash is stored', async () => {
    const { token, url } = await invite()
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0]![0]).toMatchObject({ to: 'new@pageflow.test', subject: 'Olive Owner invited you to Pageflow', text: expect.stringContaining(url) as string })
    const stored = ['invites', 'audit_log', 'settings'].map((table) => JSON.stringify(t.db.all(`SELECT * FROM ${table}`))).join()
    expect(stored).toContain('new@pageflow.test')
    expect(stored).not.toContain(token)
  })

  it('are created even when the email can’t be sent, and the log has no link', async () => {
    const lines: string[] = []
    t.log = createLogger({ write: (line) => lines.push(line) })
    send.mockImplementation(({ text }) => Promise.reject(new Error(`refused: ${text}`)))
    const { token } = await invite()
    await expect.poll(() => lines.join()).toContain('an email wasn’t sent')
    expect(lines.join()).not.toContain(token)
    await accept(token)
  })

  it('get a new link and a new week when resent', async () => {
    const { invite: first, token } = await invite()
    await invite('second@pageflow.test')
    t.db.run('UPDATE invites SET expires_at = ? WHERE id = ?', isoIn(-1), first.id)
    await expect(call(t, null, 'auth.getInvite', token)).rejects.toMatchObject({ code: 'expired' })
    await expect(accept(token)).rejects.toMatchObject({ code: 'expired' })
    expect((await call(t, t.member, 'members.invites')).map((i) => [i.email, i.status])).toEqual([['second@pageflow.test', 'pending'], ['new@pageflow.test', 'expired']])
    const again = await call(t, t.owner, 'members.resendInvite', first.id)
    expect(again.invite).toMatchObject({ id: first.id, status: 'pending' })
    expect(send).toHaveBeenCalledTimes(3)
    await expect(accept(token)).rejects.toMatchObject({ code: 'not_found' })
    await accept(tokenOf(again.url))
    await expect(call(t, t.owner, 'members.resendInvite', first.id)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('stop working when revoked', async () => {
    const { invite: created, token } = await invite()
    await call(t, t.owner, 'members.revokeInvite', created.id)
    await expect(call(t, null, 'auth.getInvite', token)).rejects.toMatchObject({ code: 'not_found' })
    await expect(accept(token)).rejects.toMatchObject({ code: 'not_found' })
    await expect(call(t, t.owner, 'members.resendInvite', created.id)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('refuse members, duplicates and anything that isn’t one address', async () => {
    const { invite: created } = await invite()
    await expect(invite('MEMBER@pageflow.test')).rejects.toMatchObject({ fields: { email: 'This person is already a member.' } })
    await expect(invite()).rejects.toMatchObject({ fields: { email: 'This person already has an invite.' } })
    for (const email of ['', 'new', 'a@b', 'a@b.test,c', 'a@b.test, c@d.test', '<a@b.test>', 'a@b.test\r\nBcc: c@d.test']) await expect(invite(email), email).rejects.toMatchObject({ code: 'invalid', fields: { email: expect.any(String) as string } })
    // An expired invite doesn't block a new one, which takes its place.
    t.db.run('UPDATE invites SET expires_at = ? WHERE id = ?', isoIn(-1), created.id)
    const next = await invite()
    expect((await call(t, t.owner, 'members.invites')).map((i) => i.id)).toEqual([next.invite.id])
  })
})

describe('removing a member', () => {
  it('ends sessions, sockets, runs and open links at once', async () => {
    const cookie = cookieFor(t, t.member)
    const reset = new OneTimeTokens(t.db).issue('reset', t.member.userId, HOUR)
    await call(t, t.owner, 'members.remove', t.member.userId)
    expect(await call(t, cookie, 'auth.me')).toBeNull()
    expect(t.db.all('SELECT 1 FROM sessions WHERE user_id = ?', t.member.userId)).toEqual([])
    expect(events).toContainEqual({ kind: 'end', userId: t.member.userId })
    expect(stopRuns).toHaveBeenCalledExactlyOnceWith({ userId: t.member.userId })
    await expect(call(t, null, 'auth.resetPassword', { token: reset, password: 'long enough' })).rejects.toMatchObject({ code: 'expired' })
    expect(t.db.one('SELECT actor_id, target_id FROM audit_log WHERE action = ?', 'member.removed')).toEqual({ actor_id: t.owner.userId, target_id: t.member.userId })
    expect((await call(t, t.owner, 'members.list')).map((u) => u.id)).toEqual([t.owner.userId])
  })

  it('lets them be invited again as a new person', async () => {
    await call(t, t.owner, 'members.remove', t.member.userId)
    const user = await accept((await invite('member@pageflow.test')).token)
    expect(user.id).not.toBe(t.member.userId)
    expect((await call(t, t.owner, 'members.list')).map((u) => u.id)).toEqual([t.owner.userId, user.id])
  })

  it('never removes the owner', async () => {
    await expect(call(t, t.owner, 'members.remove', t.owner.userId)).rejects.toMatchObject({ code: 'invalid', message: 'The owner can’t be removed.' })
    await expect(call(t, t.owner, 'members.remove', 'u_unknown')).rejects.toMatchObject({ code: 'not_found' })
    expect(stopRuns).not.toHaveBeenCalled()
  })
})

describe('the workspace', () => {
  it('has defaults, and saves only what was sent', async () => {
    const defaults = { name: 'Pageflow', logo: null, defaultPrompt: 'Create a landing page from this client brief using the selected template.', membersCanUseAi: true, shareLinkDays: 7 }
    const pageHosts = { public: new URL(PUBLIC).host, private: new URL(PRIVATE).host }
    expect(await call(t, t.member, 'workspace.get')).toEqual({ ...defaults, pageHosts })
    await call(t, t.owner, 'workspace.update', { name: ' Fieldnote ' })
    expect(await call(t, t.owner, 'workspace.update', { shareLinkDays: 90, membersCanUseAi: false })).toEqual({ ...defaults, name: 'Fieldnote', shareLinkDays: 90, membersCanUseAi: false, pageHosts })
    expect(t.db.setting('workspace')).toEqual(workspaceSettings(t.db))
    expect(events).toContainEqual(expect.objectContaining({ topic: 'workspace' }))
  })

  it('refuses values that make no sense, also without the HTTP checks', () => {
    for (const patch of [{ name: ' ' }, { name: 'x'.repeat(81) }, { defaultPrompt: ' ' }, { defaultPrompt: 'x'.repeat(5001) }, { shareLinkDays: 0 }, { shareLinkDays: 91 }, { shareLinkDays: 1.5 }])
      expect(() => t.workspace.update(t.owner, patch), JSON.stringify(patch).slice(0, 40)).toThrow(expect.objectContaining({ code: 'invalid', fields: { [Object.keys(patch)[0]!]: expect.any(String) as string } }) as Error)
    expect(t.db.setting('workspace')).toBeUndefined()
  })
})

it('keeps members out of what only the owner may do, also without HTTP', () => {
  const { members, workspace, member } = t
  for (const act of [
    () => members.invite(member, 'x@y.test'),
    () => members.remove(member, t.owner.userId),
    () => members.resendInvite(member, 'inv_1'),
    () => members.revokeInvite(member, 'inv_1'),
    () => workspace.update(member, { name: 'Mine' }),
  ])
    expect(act).toThrow(expect.objectContaining({ code: 'forbidden' }) as Error)
})
