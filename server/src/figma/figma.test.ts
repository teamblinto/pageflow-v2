import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFigma } from '.'
import { APP, call, cookieFor, request, setup, tempDir, type TestContext } from '../../test/helpers'
import type { Actor } from '../http/context'
import { Lifecycle } from '../ops/lifecycle'
import { createFigmaClient } from './client'
import { comeBack, connectFigma, startFakeFigma, toFigma, type FakeFigma } from './testkit'

let t: TestContext
let fake: FakeFigma
let logged: unknown[]
const use = (context: TestContext) => {
  logged = []
  // Everything, with what an error would show.
  for (const level of ['debug', 'info', 'warn', 'error'] as const)
    vi.spyOn(context.log, level).mockImplementation((...args: unknown[]) => void logged.push(args.map((a) => JSON.stringify(a, (_k, v: unknown) => (v instanceof Error ? `${v.message} ${v.stack} ${String(v.cause)}` : v)))))
  return Object.assign(context, { figma: createFigma(context, { url: fake.url }) })
}
beforeEach(async () => {
  fake = await startFakeFigma()
  t = use(setup({ env: { NODE_ENV: 'test', PAGEFLOW_RATE_LIMIT_SCALE: '1000' } }))
})
afterEach(async () => {
  // Whatever a test did, nothing secret may be in the logs or the database.
  const seen = JSON.stringify([logged, t.db.all('SELECT * FROM audit_log')])
  expect(seen).not.toMatch(/(access|refresh)-token-|secret-(value|\d)|code-\d/)
  vi.useRealTimers()
  vi.restoreAllMocks()
  await t.cleanup()
  await fake.close()
})

const fileOf = (a: Actor) => join(t.config.homeDir, 'figma', `${a.userId}.json`)
const status = async (a: Actor) => (await call(t, a, 'figma.get')).status
const read = (a: Actor) => t.figma.read(a.userId, 'get_metadata', { fileKey: 'k', nodeId: '0:1' }, new AbortController().signal)
/** The file as it would be when the token has an hour less to live. */
const age = (a: Actor) => {
  const login = JSON.parse(readFileSync(fileOf(a), 'utf8')) as { tokens: { expiresAt: number } }
  login.tokens.expiresAt = Date.now() - 1
  writeFileSync(fileOf(a), JSON.stringify(login))
  restart()
}
const restart = () => Object.assign(t, { figma: createFigma(t, { url: fake.url }) })
const actions = () => t.db.all<{ action: string; actor_id: string }>("SELECT action, actor_id FROM audit_log WHERE action LIKE 'figma.%' ORDER BY rowid")
/** Holds one address until it is let go. */
function hold(path: string) {
  const [arrived, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  fake.intercept = async (at) => {
    if (at === path) {
      arrived.resolve()
      await go.promise
    }
    return null
  }
  return { arrived: arrived.promise, go: () => go.resolve() }
}

describe('connecting', () => {
  it('signs in with discovery, registration, PKCE, state and resource, and keeps the login in a private file', async () => {
    expect(await call(t, t.member, 'figma.get')).toEqual({ status: 'disconnected', account: null, connectedAt: null })
    const { start, figma, cookie } = await toFigma(t, t.member)
    expect(start.headers.getSetCookie()[0]).toMatch(/^__Host-pageflow-figma=[^;]+; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/)
    expect(Object.fromEntries(new URL(figma).searchParams)).toMatchObject({ response_type: 'code', code_challenge_method: 'S256', resource: fake.url, scope: 'mcp:connect', redirect_uri: `${APP}/api/figma/callback` })
    expect(JSON.parse(fake.requests.find((r) => r.path === '/register')!.body)).toMatchObject({ client_name: 'Pageflow', token_endpoint_auth_method: 'client_secret_basic' })
    expect(await comeBack(t, fake.allow(figma), cookie)).toBe('connected')
    expect(await call(t, t.member, 'figma.get')).toEqual({ status: 'connected', account: 'designer@figma.test', connectedAt: expect.any(String) as string })
    expect(await status(t.owner)).toBe('disconnected')
    expect(readdirSync(join(t.config.homeDir, 'figma'))).toEqual([`${t.member.userId}.json`])
    if (process.platform !== 'win32') expect(statSync(fileOf(t.member)).mode & 0o777).toBe(0o600)
    expect(actions()).toEqual([{ action: 'figma.connected', actor_id: t.member.userId }])
    // It is still there after a restart.
    restart()
    expect((await read(t.member)).text).toBe('get_metadata says hello')
  })

  it('says what to do when Figma hasn’t approved this app, and works with an approved one', async () => {
    fake.intercept = (path) => (path === '/register' ? { status: 403, body: 'Forbidden' } : null)
    await expect(call(t, t.member, 'figma.connect')).rejects.toMatchObject({ code: 'forbidden', message: expect.stringContaining('approved') as string })
    const { figma, cookie } = await toFigma(t, t.member, { id: ' own-app ', secret: 'own-secret-value' })
    expect(await comeBack(t, fake.allow(figma), cookie)).toBe('connected')
    // Reconnecting doesn't ask for the app again.
    expect(new URL((await toFigma(t, t.member)).figma).searchParams.get('client_id')).toBe('own-app')
    await expect(call(t, t.owner, 'figma.connect', { id: 'x', secret: ' ' })).rejects.toMatchObject({ code: 'invalid', fields: { secret: expect.any(String) as string } })
  })

  it('uses the workspace’s app, whose secret stays out of the member’s file', async () => {
    const secrets = tempDir()
    writeFileSync(join(secrets.dir, 'secret'), 'workspace-secret-value')
    await t.cleanup()
    t = use(setup({ env: { NODE_ENV: 'test', PAGEFLOW_FIGMA_CLIENT_ID: 'workspace-app', PAGEFLOW_FIGMA_CLIENT_SECRET_FILE: join(secrets.dir, 'secret') } }))
    await connectFigma(t, fake, t.member)
    expect(fake.requests.some((r) => r.path === '/register')).toBe(false)
    expect(readFileSync(fileOf(t.member), 'utf8')).not.toContain('workspace-secret-value')
    age(t.member)
    await read(t.member)
    secrets.remove()
  })

  it('can only be finished once, by the same member in the same browser, with the same state', async () => {
    const { session, figma, cookie } = await toFigma(t, t.member)
    const back = fake.allow(figma)
    const flowCookie = cookie.split('; ')[1]!
    expect(await comeBack(t, back, session)).toBe('expired')
    expect(await comeBack(t, back, flowCookie)).toBe('expired')
    expect(await comeBack(t, back, `${cookieFor(t, t.owner)}; ${flowCookie}`)).toBe('expired')
    // The same member, signed in somewhere else.
    expect(await comeBack(t, back, `${cookieFor(t, t.member)}; ${flowCookie}`)).toBe('expired')
    const forged = new URL(back)
    forged.searchParams.set('state', 'x')
    expect(await comeBack(t, forged, cookie)).toBe('expired')
    expect(fake.requests.some((r) => r.path === '/token')).toBe(false)
    expect(await comeBack(t, back, cookie)).toBe('connected')
    expect(await comeBack(t, back, cookie)).toBe('expired')
    expect(await status(t.owner)).toBe('disconnected')
  })

  it('refuses an answer from another server', async () => {
    for (const change of [(u: URL) => u.searchParams.set('iss', 'https://evil.test'), (u: URL) => u.searchParams.delete('iss')]) {
      const { figma, cookie } = await toFigma(t, t.member)
      const back = fake.allow(figma)
      change(back)
      expect(await comeBack(t, back, cookie)).toBe('failed')
    }
    expect(fake.requests.some((r) => r.path === '/token')).toBe(false)
  })

  it('tells a change of mind from a failure, and never repeats what Figma wrote', async () => {
    const answer = async (change: (u: URL) => void) => {
      const { figma, cookie } = await toFigma(t, t.member)
      const back = fake.allow(figma)
      change(back)
      return comeBack(t, back, cookie)
    }
    expect(await answer((u) => u.searchParams.set('error', 'access_denied'))).toBe('cancelled')
    expect(await answer((u) => u.searchParams.set('error', '<b>free text</b>'))).toBe('failed')
    expect(await answer((u) => u.searchParams.set('code', 'code-0'))).toBe('failed')
    expect(await status(t.member)).toBe('disconnected')
    // Not signed in, or nothing was started.
    expect((await request(t, `${APP}/api/figma/start`)).headers.get('location')).toBe(`${APP}/settings/connections?figma=expired`)
    expect((await request(t, `${APP}/api/figma/start`, { as: t.owner })).headers.get('location')).toBe(`${APP}/settings/connections?figma=expired`)
  })

  it.each([
    ['another issuer', { issuer: 'https://evil.test' }],
    ['a sign-in page somewhere else', { authorization_endpoint: 'https://evil.test/authorize' }],
    ['no S256', { code_challenge_methods_supported: ['plain'] }],
  ])('doesn’t start with metadata that has %s', async (_what, metadata) => {
    fake.metadata = metadata
    await expect(call(t, t.member, 'figma.connect')).rejects.toMatchObject({ code: 'network' })
  })

  it('never sends a code, secret or token to another host or after a redirect', async () => {
    fake.metadata = { token_endpoint: 'https://evil.test/token' }
    const away = vi.spyOn(globalThis, 'fetch')
    const first = await toFigma(t, t.member)
    expect(await comeBack(t, fake.allow(first.figma), first.cookie)).toBe('failed')
    expect(away.mock.calls.map(([to]) => new URL(to as string | URL).origin).every((origin) => origin === fake.origin)).toBe(true)
    fake.metadata = {}
    fake.intercept = (path) => (path === '/token' ? { status: 302 } : null)
    const second = await toFigma(t, t.member)
    expect(await comeBack(t, fake.allow(second.figma), second.cookie)).toBe('failed')
  })

  it('reaches nothing but figma.com over https', () => {
    const { allowed } = createFigmaClient({ url: 'https://mcp.figma.com/mcp', version: 'test' })
    for (const ok of ['https://api.figma.com/v1/oauth/token', 'https://www.figma.com/oauth/mcp', 'https://figma.com/x']) expect(allowed(ok), ok).toBe(true)
    for (const no of ['http://api.figma.com/', 'https://evilfigma.com/', 'https://figma.com.evil.test/', 'https://figma.com@evil.test/', 'https://u:p@figma.com/', 'https://figma.com:8443/', 'https://127.0.0.1/', 'nonsense']) expect(allowed(no), no).toBe(false)
  })
})

describe('renewing the login', () => {
  beforeEach(() => connectFigma(t, fake, t.member))
  const renewals = () => fake.requests.filter((r) => r.path === '/token' && r.body.includes('grant_type=refresh_token')).length

  it('renews once for calls at the same time, and keeps the replaced refresh token', async () => {
    age(t.member)
    await Promise.all([read(t.member), read(t.member), read(t.member)])
    expect(renewals()).toBe(1)
    age(t.member)
    await read(t.member)
    expect(renewals()).toBe(2)
  })

  it('renews when Figma stops accepting the token early', async () => {
    fake.access.clear()
    expect((await read(t.member)).text).toBe('get_metadata says hello')
    expect(renewals()).toBe(1)
  })

  it('has expired when Figma refuses, and works again after reconnecting', async () => {
    fake.access.clear()
    fake.refresh.clear()
    await expect(read(t.member)).rejects.toMatchObject({ code: 'expired', message: expect.stringContaining('Settings → Connections') as string })
    expect(await call(t, t.member, 'figma.get')).toMatchObject({ status: 'expired', account: 'designer@figma.test' })
    await expect(read(t.member)).rejects.toMatchObject({ code: 'expired' })
    expect(renewals()).toBe(1)
    await connectFigma(t, fake, t.member)
    expect(await status(t.member)).toBe('connected')
  })

  it('stays connected when Figma only can’t be reached', async () => {
    age(t.member)
    fake.intercept = (path) => (path === '/token' ? { status: 503, body: 'down' } : null)
    await expect(read(t.member)).rejects.toMatchObject({ code: 'network' })
    expect(await status(t.member)).toBe('connected')
    fake.intercept = () => null
    await read(t.member)
  })
})

describe('disconnecting', () => {
  it('deletes and revokes the login', async () => {
    await connectFigma(t, fake, t.member)
    await call(t, t.member, 'figma.disconnect')
    expect(existsSync(fileOf(t.member))).toBe(false)
    expect(await status(t.member)).toBe('disconnected')
    await vi.waitFor(() => expect(fake.revoked).toEqual(['refresh-token-3', 'access-token-3']))
    await expect(read(t.member)).rejects.toMatchObject({ code: 'forbidden' })
    await call(t, t.member, 'figma.disconnect')
    expect(actions().map((a) => a.action)).toEqual(['figma.connected', 'figma.disconnected'])
  })

  it('works while Figma is away', async () => {
    await connectFigma(t, fake, t.member)
    await fake.close()
    await call(t, t.member, 'figma.disconnect')
    expect(existsSync(fileOf(t.member))).toBe(false)
    await vi.waitFor(() => expect(JSON.stringify(logged)).toContain('couldn’t be revoked'))
  })

  it('isn’t undone by a renewal on its way', async () => {
    await connectFigma(t, fake, t.member)
    age(t.member)
    const held = hold('/token')
    const holdToken = fake.intercept
    // The old login is revoked only after Figma has given out the new one.
    fake.intercept = async (path, body) => {
      if (path === '/revoke') await vi.waitFor(() => expect(fake.access.size + fake.revoked.length).toBeGreaterThan(1))
      return holdToken(path, body)
    }
    const reading = expect(read(t.member)).rejects.toMatchObject({ code: 'forbidden' })
    await held.arrived
    await call(t, t.member, 'figma.disconnect')
    held.go()
    await reading
    expect(await status(t.member)).toBe('disconnected')
    expect(existsSync(fileOf(t.member))).toBe(false)
    await vi.waitFor(() => expect([...fake.access.keys(), ...fake.refresh.keys()]).toEqual([]))
  })

  it('isn’t undone by a sign-in on its way', async () => {
    const { figma, cookie } = await toFigma(t, t.member)
    const held = hold('/token')
    const finishing = comeBack(t, fake.allow(figma), cookie)
    await held.arrived
    await call(t, t.member, 'figma.disconnect')
    held.go()
    expect(await finishing).toBe('expired')
    expect(await status(t.member)).toBe('disconnected')
    expect(existsSync(fileOf(t.member))).toBe(false)
    await vi.waitFor(() => expect(fake.access.size + fake.refresh.size).toBe(0))
  })

  it('happens to a removed member, also when the server stopped before', async () => {
    await connectFigma(t, fake, t.member)
    const file = readFileSync(fileOf(t.member))
    await call(t, t.owner, 'members.remove', t.member.userId)
    expect(existsSync(fileOf(t.member))).toBe(false)
    await connectFigma(t, fake, t.owner)
    writeFileSync(fileOf(t.member), file)
    const lifecycle = new Lifecycle(t.log)
    createFigma({ ...t, lifecycle }, { url: fake.url })
    await lifecycle.start()
    await lifecycle.stop()
    expect(readdirSync(join(t.config.homeDir, 'figma'))).toEqual([`${t.owner.userId}.json`])
  })
})

describe('reading', () => {
  beforeEach(() => connectFigma(t, fake, t.member))

  it('sends only arguments Figma knows, and calls nothing that changes a file', async () => {
    await t.figma.read(t.member.userId, 'get_metadata', { fileKey: 'k', nodeId: '1:2', maxDimension: 5 }, new AbortController().signal)
    expect(fake.calls).toEqual([{ name: 'get_metadata', args: { fileKey: 'k', nodeId: '1:2' }, account: 'designer@figma.test' }])
    fake.tools = fake.tools.map((tool) => (tool.name === 'get_metadata' ? { ...tool, annotations: { readOnlyHint: false } } : tool))
    await expect(read(t.member)).rejects.toMatchObject({ code: 'not_found' })
    fake.tools = []
    await expect(read(t.member)).rejects.toMatchObject({ code: 'not_found' })
    expect(fake.calls).toHaveLength(1)
  })

  const says = (text: string) => ({ isError: true, content: [{ type: 'text', text }] })
  it.each([
    ['the limit', () => says('You’ve reached the Figma MCP tool call limit on the Starter plan'), 'rate_limited'],
    ['no access', () => says('This figma file could not be accessed. Make sure you have edit access'), 'forbidden'],
  ])('explains %s', async (_what, result, code) => {
    fake.result = result
    await expect(read(t.member)).rejects.toMatchObject({ code })
    expect(await status(t.member)).toBe('connected')
  })
  it.each([[429, 'rate_limited'], [403, 'forbidden'], [500, 'network']])('explains status %i', async (answer, code) => {
    fake.intercept = (path) => (path === '/mcp' ? { status: answer, body: 'no' } : null)
    await expect(read(t.member)).rejects.toMatchObject({ code })
  })

  it('gives up on an answer that is too long', async () => {
    fake.result = () => ({ content: [{ type: 'text', text: 'x'.repeat(21 * 1024 * 1024) }] })
    await expect(read(t.member)).rejects.toMatchObject({ code: 'network' })
  })

  it('opens the picture of a screenshot without the token, and only from Figma', async () => {
    const shot = () => t.figma.read(t.member.userId, 'get_screenshot', { fileKey: 'k', nodeId: '1:2' }, new AbortController().signal)
    fake.intercept = (path) => (path === '/asset' ? { body: Buffer.from('picture') } : null)
    let link = `${fake.origin}/asset`
    fake.result = () => ({ content: [{ type: 'text', text: JSON.stringify({ image_url: link, width: 1 }) }] })
    const { images, text } = await shot()
    expect([Buffer.from(images[0]!).toString(), text]).toEqual(['picture', ''])
    expect(fake.requests.find((r) => r.path === '/asset')!.headers.authorization).toBeUndefined()
    link = 'https://evil.test/asset'
    const away = vi.spyOn(globalThis, 'fetch')
    await expect(shot()).rejects.toMatchObject({ code: 'network' })
    expect(away.mock.calls.some(([to]) => new URL(to as string | URL).hostname === 'evil.test')).toBe(false)
  })
})
