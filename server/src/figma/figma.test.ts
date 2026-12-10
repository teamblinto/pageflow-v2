import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFigma } from '.'
import { call, setup, type TestContext } from '../../test/helpers'
import type { Actor } from '../http/context'
import { Lifecycle } from '../ops/lifecycle'
import type { FigmaTool } from './process'
import { isFigma, toResult } from './result'
import { connectFigma, startFakeFigma, type FakeFigma } from './testkit'

/** The real Claude Code with a Figma on this computer. */

let t: TestContext
let fake: FakeFigma
let logged: unknown[]
const figmas: Lifecycle[] = []
/** A Figma of its own, with what only starts and stops it. */
async function restart() {
  for (const old of figmas.splice(0)) await old.stop()
  const lifecycle = new Lifecycle(t.log)
  Object.assign(t, { figma: createFigma({ ...t, lifecycle }, { url: fake.url }) })
  figmas.push(lifecycle)
  await lifecycle.start()
}
beforeEach(async () => {
  fake = await startFakeFigma()
  t = setup({ env: { NODE_ENV: 'test', PAGEFLOW_RATE_LIMIT_SCALE: '1000' } })
  logged = []
  for (const level of ['debug', 'info', 'warn', 'error'] as const)
    vi.spyOn(t.log, level).mockImplementation((...args: unknown[]) => void logged.push(args.map((a) => JSON.stringify(a, (_k, v: unknown) => (v instanceof Error ? `${v.message} ${v.stack} ${String(v.cause)}` : v)))))
  await restart()
})
afterEach(async () => {
  // Whatever a test did, nothing secret may be in the logs or the database.
  const seen = JSON.stringify([logged, t.db.all('SELECT * FROM audit_log')])
  expect(seen).not.toMatch(/(access|refresh)-token-|registered-secret|code-\d/)
  for (const old of figmas.splice(0)) await old.stop()
  vi.restoreAllMocks()
  await t.cleanup()
  await fake.close()
})

const folder = (a: Actor) => join(t.config.homeDir, 'figma', a.userId)
const status = async (a: Actor) => (await call(t, a, 'figma.get')).status
const read = (a: Actor, tool: FigmaTool = 'get_metadata') => t.figma.read(a.userId, tool, { fileKey: 'k', nodeId: '0:1' }, new AbortController().signal)
const actions = () => t.db.all<{ action: string; actor_id: string }>("SELECT action, actor_id FROM audit_log WHERE action LIKE 'figma.%' ORDER BY rowid")
const gone = (a: Actor) => vi.waitFor(() => expect(existsSync(folder(a))).toBe(false), 15_000)
const nothingLeft = () => vi.waitFor(() => expect([...fake.access.keys(), ...fake.refresh.keys()]).toEqual([]), 15_000)

describe('connecting', () => {
  it('lets Claude Code sign in, with a login for each member that survives a restart', async () => {
    expect(await call(t, t.member, 'figma.get')).toEqual({ status: 'disconnected', account: null, connectedAt: null })
    const { url } = await call(t, t.member, 'figma.connect')
    // It is Claude Code that asks, by its own name and with its own way back.
    expect(JSON.parse(fake.requests.find((r) => r.path === '/register')!.body)).toMatchObject({ client_name: expect.stringContaining('Claude Code') as string })
    expect(new URL(url).searchParams.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+\/callback$/)
    expect(await call(t, t.member, 'figma.complete', ` ${fake.allow(url, 'member@figma.test').href} `)).toEqual({ status: 'connected', account: 'member@figma.test', connectedAt: expect.any(String) as string })
    expect(await status(t.owner)).toBe('disconnected')
    await expect(read(t.owner)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(call(t, t.member, 'figma.connect')).rejects.toMatchObject({ code: 'conflict' })
    await connectFigma(t, fake, t.owner, 'owner@figma.test')
    await restart()
    expect((await read(t.member)).text).toBe('get_metadata says hello')
    await read(t.owner)
    expect(fake.calls.map((c) => c.account)).toEqual(['member@figma.test', 'owner@figma.test'])
    expect(actions()).toEqual([{ action: 'figma.connected', actor_id: t.member.userId }, { action: 'figma.connected', actor_id: t.owner.userId }])
  })

  it('notices by itself when the browser is on this computer', async () => {
    const { url } = await call(t, t.member, 'figma.connect')
    const address = fake.allow(url)
    expect((await fetch(address)).status).toBe(200)
    await vi.waitFor(async () => expect(await status(t.member)).toBe('connected'), 15_000)
    // Pasting it as well does no harm.
    expect(await call(t, t.member, 'figma.complete', address.href)).toMatchObject({ status: 'connected' })
  })

  it('takes only the address of this member’s own sign-in', async () => {
    const mine = fake.allow((await call(t, t.member, 'figma.connect')).url).href
    const theirs = fake.allow((await call(t, t.owner, 'figma.connect')).url).href
    for (const wrong of [theirs, 'nonsense', 'http://localhost:1/callback?code=code-9']) await expect(call(t, t.member, 'figma.complete', wrong)).rejects.toMatchObject({ code: 'invalid', fields: { address: expect.any(String) as string } })
    expect(fake.requests.some((r) => r.path === '/token')).toBe(false)
    // Mistakes don't end it.
    expect(await call(t, t.member, 'figma.complete', mine)).toMatchObject({ status: 'connected' })
    expect(await status(t.owner)).toBe('disconnected')
  })

  it('leaves nothing behind when it is cancelled, refused or fails', async () => {
    const start = async () => fake.allow((await call(t, t.member, 'figma.connect')).url)
    const cancelled = await start()
    await call(t, t.member, 'figma.cancel')
    await expect(call(t, t.member, 'figma.complete', cancelled.href)).rejects.toMatchObject({ code: 'expired' })
    const refused = await start()
    refused.searchParams.delete('code')
    refused.searchParams.set('error', 'access_denied')
    await expect(call(t, t.member, 'figma.complete', refused.href)).rejects.toMatchObject({ code: 'expired', message: expect.stringContaining('didn’t allow') as string })
    const broken = await start()
    broken.searchParams.set('code', 'code-0')
    await expect(call(t, t.member, 'figma.complete', broken.href)).rejects.toMatchObject({ code: 'network' })
    await gone(t.member)
    expect(await status(t.member)).toBe('disconnected')
    expect(actions()).toEqual([])
  })

  it('sends nobody to a sign-in page that isn’t Figma’s', async () => {
    fake.metadata = { authorization_endpoint: 'https://evil.test/authorize' }
    await expect(call(t, t.member, 'figma.connect')).rejects.toMatchObject({ code: 'network' })
    for (const ok of ['https://api.figma.com/v1/x', 'https://www.figma.com/oauth/mcp', 'https://figma.com/x']) expect(isFigma(ok, 'https://mcp.figma.com/mcp'), ok).toBe(true)
    for (const no of ['http://api.figma.com/', 'https://evilfigma.com/', 'https://figma.com.evil.test/', 'https://figma.com@evil.test/', 'https://u:p@figma.com/', 'https://figma.com:8443/', 'https://127.0.0.1/', 'nonsense']) expect(isFigma(no, 'https://mcp.figma.com/mcp'), no).toBe(false)
  })
})

describe('an expired login', () => {
  beforeEach(() => connectFigma(t, fake, t.member))

  it('is renewed by Claude Code, and has ended when Figma refuses', async () => {
    fake.access.clear()
    await Promise.all([read(t.member), read(t.member)])
    expect(fake.requests.filter((r) => r.path === '/token' && r.body.includes('grant_type=refresh_token'))).toHaveLength(1)
    fake.access.clear()
    fake.refresh.clear()
    await expect(read(t.member)).rejects.toMatchObject({ code: 'expired', message: expect.stringContaining('Settings → Connections') as string })
    expect(await call(t, t.member, 'figma.get')).toMatchObject({ status: 'expired', account: 'designer@figma.test' })
    await expect(read(t.member)).rejects.toMatchObject({ code: 'expired' })
    // Changing one's mind keeps what was there.
    await call(t, t.member, 'figma.connect')
    await call(t, t.member, 'figma.cancel')
    expect(await status(t.member)).toBe('expired')
    await connectFigma(t, fake, t.member)
    expect((await read(t.member)).text).toBe('get_metadata says hello')
  })

  it('can be replaced when only Figma’s sign-in was away for a moment', async () => {
    fake.access.clear()
    fake.intercept = (path) => (path === '/token' ? { status: 503 } : null)
    await expect(read(t.member)).rejects.toMatchObject({ code: 'expired' })
    // The old login would work again.
    fake.intercept = () => null
    await connectFigma(t, fake, t.member, 'other@figma.test')
    await read(t.member)
    expect(fake.calls.at(-1)?.account).toBe('other@figma.test')
  })

  it('isn’t the same as a Figma that can’t be reached', async () => {
    await fake.close()
    await restart()
    await expect(read(t.member)).rejects.toMatchObject({ code: 'network' })
    expect(await status(t.member)).toBe('connected')
  })
})

describe('disconnecting', () => {
  it('signs out at Figma and deletes the folder', async () => {
    await connectFigma(t, fake, t.member)
    await call(t, t.member, 'figma.disconnect')
    expect(await status(t.member)).toBe('disconnected')
    await expect(read(t.member)).rejects.toMatchObject({ code: 'forbidden' })
    await gone(t.member)
    await nothingLeft()
    await call(t, t.member, 'figma.disconnect')
    expect(actions().map((a) => a.action)).toEqual(['figma.connected', 'figma.disconnected'])
    await connectFigma(t, fake, t.member)
  })

  it('works while Figma is away', async () => {
    await connectFigma(t, fake, t.member)
    await fake.close()
    await call(t, t.member, 'figma.disconnect')
    await gone(t.member)
  })

  it('isn’t undone by a call or a sign-in on its way', async () => {
    const [arrived, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    fake.intercept = async (path) => {
      if (path === '/token') {
        arrived.resolve()
        await go.promise
      }
      return null
    }
    const { url } = await call(t, t.member, 'figma.connect')
    const finishing = expect(call(t, t.member, 'figma.complete', fake.allow(url).href)).rejects.toMatchObject({ code: 'expired' })
    await arrived.promise
    await call(t, t.member, 'figma.disconnect')
    go.resolve()
    await finishing
    await gone(t.member)
    await nothingLeft()

    fake.intercept = () => null
    await connectFigma(t, fake, t.member)
    const asked = Promise.withResolvers<void>()
    fake.intercept = async (_path, body) => {
      if (!body.includes('tools/call')) return null
      asked.resolve()
      await new Promise((resolve) => setTimeout(resolve, 300))
      return null
    }
    const reading = expect(read(t.member)).rejects.toMatchObject({ code: 'forbidden' })
    await asked.promise
    await call(t, t.member, 'figma.disconnect')
    await reading
    await gone(t.member)
  })

  it('happens to a removed member, also when the server stopped before', async () => {
    await connectFigma(t, fake, t.member)
    await call(t, t.owner, 'members.remove', t.member.userId)
    await gone(t.member)
    await nothingLeft()
    await connectFigma(t, fake, t.owner)
    mkdirSync(join(folder(t.member), 'claude'), { recursive: true })
    // From when Pageflow kept the logins itself.
    writeFileSync(join(t.config.homeDir, 'figma', `${t.owner.userId}.json`), '{}')
    await restart()
    await gone(t.member)
    expect(readdirSync(join(t.config.homeDir, 'figma'))).toEqual([t.owner.userId])
    await read(t.owner)
  })
})

describe('reading', () => {
  it('calls four tools and only while Figma says that they only read', async () => {
    await connectFigma(t, fake, t.member)
    for (const tool of ['use_figma', 'get_comments', 'whoami'] as unknown as FigmaTool[]) await expect(read(t.member, tool)).rejects.toThrow()
    expect(fake.calls).toEqual([])
    await read(t.member)
    expect(fake.calls).toEqual([{ name: 'get_metadata', args: { fileKey: 'k', nodeId: '0:1' }, account: 'designer@figma.test' }])
    fake.tools = fake.tools.map((tool) => (tool.name === 'get_metadata' ? { ...tool, annotations: {} } : tool))
    await restart()
    await expect(read(t.member)).rejects.toMatchObject({ code: 'not_found' })
    // A run that was stopped uses none of the member's allowance.
    await expect(t.figma.read(t.member.userId, 'get_screenshot', {}, AbortSignal.abort())).rejects.toThrow()
    expect(fake.calls).toHaveLength(1)
  })

  it('explains limits, missing access and other problems', async () => {
    await connectFigma(t, fake, t.member)
    const says = (text: string) => (fake.result = () => ({ isError: true, content: [{ type: 'text', text }] }))
    says('You’ve reached the Figma MCP tool call limit on the Starter plan')
    await expect(read(t.member)).rejects.toMatchObject({ code: 'rate_limited' })
    for (const no of ['Figma could not access the requested file.', 'This figma file could not be accessed. Make sure you have edit access']) {
      says(no)
      await expect(read(t.member)).rejects.toMatchObject({ code: 'forbidden' })
    }
    says('Node is invisible')
    expect(await read(t.member)).toMatchObject({ isError: true, text: 'Node is invisible' })
    fake.result = () => ({ content: [{ type: 'text', text: 'x'.repeat(11 * 1024 * 1024) }] })
    await expect(read(t.member)).rejects.toMatchObject({ code: 'network' })
    for (const [answer, body, code] of [[429, 'Too many requests', 'rate_limited'], [403, 'Forbidden', 'forbidden'], [500, 'no', 'network']] as const) {
      fake.intercept = (_path, sent) => (sent.includes('tools/call') ? { status: answer, body } : null)
      await expect(read(t.member)).rejects.toMatchObject({ code })
    }
    expect(await status(t.member)).toBe('connected')
  })

  it('opens the picture of a screenshot only from Figma', async () => {
    const shot = (image_url: string, tool: FigmaTool = 'get_screenshot') => toResult(tool, { content: [{ type: 'text', text: JSON.stringify({ image_url }) }], isError: false }, fake.url, AbortSignal.timeout(5000))
    fake.intercept = (path) => (path === '/asset' ? { body: Buffer.from('picture') } : path === '/moved' ? { status: 302 } : null)
    const { images, text } = await shot(`${fake.origin}/asset`)
    expect([Buffer.from(images[0]!).toString(), text]).toEqual(['picture', ''])
    expect((await shot(`${fake.origin}/asset`, 'get_metadata')).images).toEqual([])
    const away = vi.spyOn(globalThis, 'fetch')
    for (const no of ['https://evil.test/asset', `${fake.origin}/moved`, `${fake.origin}/none`]) await expect(shot(no)).rejects.toThrow()
    expect(away.mock.calls.some(([to]) => new URL(to as string).hostname === 'evil.test')).toBe(false)
  })
})
