import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { ApiError, WS_SESSION_ENDED, type ServerMessage, type ThreadDetail } from '@pageflow/shared'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import type { Actor } from '../src/http/context'
import type { Services } from '../src/services'
import { attachWebSocket } from '../src/ws'
import { APP, cookieFor, setup, type TestContext } from './helpers'

const thread: ThreadDetail = { id: 'th_1', kind: 'chat', title: 'Private', updatedAt: '', activeRun: null, projectId: null, messages: [], lastRun: null, usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reported: 0, unreported: 0 } }
let t: TestContext
let server: Server
let ws: ReturnType<typeof attachWebSocket>

beforeEach(async () => {
  const threads = {
    snapshot: (actor: Actor) => {
      if (actor.userId !== t.member.userId) throw new ApiError('not_found', '')
      return thread
    },
  } as unknown as Services['threads']
  t = setup({ replace: { threads } })
  server = createServer()
  ws = attachWebSocket(server, t)
  await once(server.listen(0, '127.0.0.1'), 'listening')
})
afterEach(async () => {
  await ws.close()
  server.close()
  await t.cleanup()
})

function open(o: { cookie?: string; origin?: string; host?: string }): WebSocket {
  const { port } = server.address() as AddressInfo
  return new WebSocket(`ws://127.0.0.1:${port}/api/ws`, { headers: { host: o.host ?? 'pageflow.test', origin: o.origin ?? APP, ...(o.cookie ? { cookie: o.cookie } : {}) } })
}
async function connect(actor: Actor) {
  const socket = open({ cookie: cookieFor(t, actor) })
  const got: ServerMessage[] = []
  socket.on('message', (data: Buffer) => got.push(JSON.parse(data.toString()) as ServerMessage))
  await once(socket, 'open')
  /** Everything sent before this has arrived once the answer does. */
  const settle = async () => {
    socket.send('{"t":"ping"}')
    await expect.poll(() => got.at(-1)?.t).toBe('pong')
    return got.splice(0).slice(0, -1)
  }
  return { socket, settle, send: (message: object) => socket.send(JSON.stringify(message)) }
}

it('needs a session, our origin and the app host', async () => {
  const cookie = cookieFor(t, t.member)
  for (const [o, status] of [[{}, 401], [{ cookie, origin: 'https://pf.test' }, 403], [{ cookie, host: 'pf.test' }, 404]] as const) {
    const [err] = (await once(open(o), 'error')) as [Error]
    expect(err.message).toContain(String(status))
  }
})

it('tells everyone about shared changes and only the author about a private chat', async () => {
  const [member, owner] = [await connect(t.member), await connect(t.owner)]
  t.bus.change('forms', 'form_1')
  t.bus.change('threads', 'th_1', t.member.userId)
  expect(await member.settle()).toEqual([{ t: 'change', topic: 'forms', id: 'form_1' }, { t: 'change', topic: 'threads', id: 'th_1' }])
  expect(await owner.settle()).toEqual([{ t: 'change', topic: 'forms', id: 'form_1' }])
})

it('streams a chat only to someone who may read it', async () => {
  const [member, owner] = [await connect(t.member), await connect(t.owner)]
  for (const client of [member, owner]) client.send({ t: 'watch', threadId: 'th_1' })
  expect(await member.settle()).toEqual([{ t: 'thread', thread }])
  expect(await owner.settle()).toEqual([{ t: 'gone', threadId: 'th_1' }])
  t.bus.thread('th_1', { t: 'thread', thread })
  expect(await member.settle()).toHaveLength(1)
  expect(await owner.settle()).toEqual([])
  member.send({ t: 'unwatch', threadId: 'th_1' })
  await member.settle()
  t.bus.thread('th_1', { t: 'thread', thread })
  expect(await member.settle()).toEqual([])
})

it('closes at once when the session or the membership ends', async () => {
  const [member, owner] = [await connect(t.member), await connect(t.owner)]
  t.bus.endUser(t.member.userId)
  expect((await once(member.socket, 'close'))[0]).toBe(WS_SESSION_ENDED)
  expect(await owner.settle()).toEqual([])
})

it('drops a client that sends nonsense', async () => {
  const { socket } = await connect(t.member)
  socket.send('{"t":"watch","threadId":"../x"}')
  expect((await once(socket, 'close'))[0]).toBe(1008)
})

it('doesn’t wait for a client that is asleep when the server stops', async () => {
  const [asleep, awake] = [await connect(t.member), await connect(t.owner)]
  asleep.socket.pause()
  const start = performance.now()
  const closed = once(awake.socket, 'close')
  await ws.close()
  expect(performance.now() - start).toBeLessThan(3000)
  expect((await closed)[0]).toBe(1001)
  asleep.socket.terminate()
})
