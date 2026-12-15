import type { ApiClient, ChangeEvent, Message, Run, ServerMessage, ThreadDetail, User } from '@pageflow/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onReconnect } from '@/lib/reconnect'
import { createHttpClient } from './client'

const maya: User = { id: 'u_1', name: 'Maya', email: 'maya@example.com', role: 'owner', joinedAt: '', lastActiveAt: null, hasPassword: true }

// ── Fake server ─────────────────────────────────────────────────────────────
type Answer = (args: unknown[], init: RequestInit) => unknown
let answers: Record<string, Answer>
let calls: { path: string; args: unknown }[]
class Refusal {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {}
}
const refuse = (status: number, code: string, message = 'No.', fields = {}) => new Refusal(status, JSON.stringify({ error: { code, message, fields } }))
const fakeFetch = async (path: string, init: RequestInit) => {
  const name = path.replace('/api/rpc/', '')
  const args = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown[]) : []
  calls.push({ path: name, args: typeof init.body === 'string' ? args : init.body })
  const result = await answers[name]?.(args, init)
  return result instanceof Refusal ? new Response(result.body, { status: result.status }) : new Response(JSON.stringify(result ?? null))
}

class FakeSocket {
  static all: FakeSocket[] = []
  static get last() {
    return FakeSocket.all.at(-1)!
  }
  sent: string[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  constructor(readonly url: string) {
    FakeSocket.all.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.closed = true
  }
  open() {
    this.onopen?.()
  }
  say(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
  hangUp(code = 1006) {
    this.onclose?.({ code })
  }
}
class FakeChannel {
  static all: FakeChannel[] = []
  onmessage: ((e: { data: unknown }) => void) | null = null
  constructor() {
    FakeChannel.all.push(this)
  }
  postMessage(data: unknown) {
    for (const c of FakeChannel.all) if (c !== this) c.onmessage?.({ data })
  }
}

let api: ApiClient
let events: ChangeEvent[]
const topics = () => events.map((e) => e.topic)
const count = (path: string) => calls.filter((c) => c.path === path).length

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fakeFetch)
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('BroadcastChannel', FakeChannel)
  FakeSocket.all = []
  FakeChannel.all = []
  calls = []
  events = []
  answers = { 'auth.me': () => maya }
  api = createHttpClient()
  api.subscribe((e) => events.push(e))
})
afterEach(async () => {
  // Or it keeps listening for the network.
  answers = {}
  await api.auth.signOut()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
async function connected() {
  await api.auth.me()
  FakeSocket.last.open()
  return FakeSocket.last
}

describe('calls', () => {
  it('sends the arguments and returns the result', async () => {
    answers['forms.setOpen'] = (args) => ({ args })
    expect(await api.forms.setOpen('f1', false)).toEqual({ args: ['f1', false] })
    await api.forms.create(undefined)
    expect(calls.at(-1)).toEqual({ path: 'forms.create', args: [] })
  })
  it('turns an error answer into an ApiError with its fields', async () => {
    answers['members.invite'] = () => refuse(422, 'invalid', 'Enter a full email address.', { email: 'Enter a full email address.' })
    await expect(api.members.invite('x')).rejects.toMatchObject({ name: 'ApiError', code: 'invalid', message: 'Enter a full email address.', fields: { email: 'Enter a full email address.' } })
  })
  it.each([
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch')), 'Couldn’t reach the server'],
    ['a proxy’s error page', () => new Refusal(502, '<h1>Bad gateway</h1>'), 'isn’t answering properly'],
    ['JSON that isn’t ours', () => new Refusal(500, '{"oops":true}'), 'isn’t answering properly'],
  ])('reports %s as a network problem', async (_name, answer, message) => {
    answers['projects.list'] = answer
    const error = await api.projects.list().catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'network' })
    expect((error as Error).message).toContain(message)
  })
  it('uploads files as multipart', async () => {
    answers['/api/upload/form/brief'] = () => ({ name: 'a.pdf', size: 1, type: 'application/pdf', url: '/media/x.pdf' })
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' })
    expect(await api.publicForms.upload('brief', file)).toMatchObject({ url: '/media/x.pdf' })
    expect((calls.at(-1)!.args as FormData).get('file')).toMatchObject({ name: 'a.pdf' })
  })
})

describe('large uploads', () => {
  const file = (size: number) => Object.defineProperty(new File(['x'], 'a.png', { type: 'image/png' }), 'size', { value: size })
  const cutOff = () => Promise.reject(new TypeError('Failed to fetch'))
  it('names the limit when the server hangs up in the middle of a file over it', async () => {
    answers['/api/upload/media'] = cutOff
    await expect(api.media.upload(file(6 * 1024 * 1024))).rejects.toMatchObject({ code: 'invalid', message: 'Files can be up to 5 MB.' })
    await expect(api.media.upload(file(1000))).rejects.toMatchObject({ code: 'network' })
  })
  it('says that the file is the problem when a proxy refuses it', async () => {
    answers['/api/upload/media'] = () => new Refusal(413, '<h1>Request Entity Too Large</h1>')
    await expect(api.media.upload(file(1000))).rejects.toMatchObject({ code: 'invalid', message: 'This file is too large. Use a smaller one.' })
  })
})

describe('changes', () => {
  it('announces own changes when the socket is down', async () => {
    await api.auth.me()
    await api.projects.remove('p1')
    await vi.advanceTimersByTimeAsync(100)
    expect(topics()).toEqual(['projects', 'submissions', 'templates', 'publishing', 'trash'])
  })
  it('doesn’t repeat what the server already announced', async () => {
    const socket = await connected()
    answers['projects.rename'] = () => void socket.say({ t: 'change', topic: 'projects', id: 'p1' })
    await api.projects.rename('p1', 'New')
    await vi.advanceTimersByTimeAsync(100)
    expect(events).toEqual([{ topic: 'projects', id: 'p1' }])
  })
  it('says nothing after a failed write or a read', async () => {
    answers['projects.rename'] = () => refuse(409, 'conflict')
    await api.projects.rename('p1', 'x').catch(() => undefined)
    await api.projects.get('p1')
    await vi.advanceTimersByTimeAsync(100)
    expect(events).toEqual([])
  })
})

describe('session', () => {
  it('opens no socket for visitors', async () => {
    answers['auth.me'] = () => null
    await api.publicForms.get('brief')
    await api.auth.me()
    expect(FakeSocket.all).toHaveLength(0)
  })
  it('asks once who is signed in when several calls are refused', async () => {
    await connected()
    answers['projects.list'] = answers['forms.list'] = () => refuse(401, 'unauthenticated')
    await Promise.allSettled([api.projects.list(), api.forms.list()])
    expect(topics()).toEqual(['session'])
    answers['auth.me'] = () => null
    await api.auth.me()
    expect(FakeSocket.last.closed).toBe(true)
    await api.projects.list().catch(() => undefined)
    expect(topics()).toEqual(['session'])
  })
  it('stops after 4401 and announces it', async () => {
    const socket = await connected()
    socket.hangUp(4401)
    expect(topics()).toEqual(['session'])
    await vi.advanceTimersByTimeAsync(120_000)
    expect(FakeSocket.all).toHaveLength(1)
  })
  it('uses a new socket for a new session, also when the old one is ended first', async () => {
    const old = await connected()
    answers['auth.signIn'] = () => {
      old.hangUp(4401)
      return maya
    }
    await api.auth.signIn({ email: 'a', password: 'b' })
    expect(FakeSocket.all).toHaveLength(2)
    expect(FakeSocket.last.closed).toBe(false)
  })
  it('finds out that a refused connection means the session is over', async () => {
    await api.auth.me()
    answers['auth.me'] = () => null
    FakeSocket.last.hangUp()
    await vi.advanceTimersByTimeAsync(0)
    expect(topics()).toEqual(['session'])
  })
  it('keeps trying when nobody can say whether the session is over', async () => {
    const socket = await connected()
    socket.hangUp(4401)
    answers['auth.me'] = () => Promise.reject(new TypeError('offline'))
    await api.auth.me().catch(() => undefined)
    expect(FakeSocket.all).toHaveLength(2)
  })
  it('tells other tabs about signing in and out', async () => {
    const other = createHttpClient()
    const heard: string[] = []
    other.subscribe((e) => heard.push(e.topic))
    await api.auth.signIn({ email: 'a', password: 'b' })
    await api.auth.signOut()
    expect(heard).toEqual(['session', 'session'])
    expect(events).toEqual([])
  })
  it('ignores who was signed in before this tab signed out', async () => {
    let answer = (_user: User) => undefined as void
    answers['auth.me'] = () => new Promise<User>((resolve) => (answer = resolve))
    const slow = api.auth.me()
    await api.auth.signOut()
    answer(maya)
    await slow
    expect(FakeSocket.all).toHaveLength(0)
  })
})

describe('live threads', () => {
  const run: Run = { id: 'r1', threadId: 't1', kind: 'chat', status: 'running', modelId: 'm', effort: null, fast: false, usage: null, startedBy: 'u_1', startedAt: '', finishedAt: null, progress: null, error: null }
  const message = (id: string, text: string): Message => ({ id, threadId: 't1', role: 'assistant', authorId: null, refs: [], parts: [{ type: 'text', text }], createdAt: '', runId: 'r1' })
  const thread = (...messages: Message[]): ThreadDetail => ({ id: 't1', kind: 'chat', title: 'T', updatedAt: '', projectId: null, messages, activeRun: run, lastRun: run, usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reported: 0, unreported: 0 } })
  const texts = (t: ThreadDetail | undefined) => t?.messages.map((m) => m.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''))
  let seen: ThreadDetail[]
  beforeEach(() => void (seen = []))
  const watch = () => api.threads.watch('t1', (t) => seen.push(t))

  it('merges the message being written into the last snapshot', async () => {
    const socket = await connected()
    watch()
    expect(socket.sent).toEqual(['{"t":"watch","threadId":"t1"}'])
    socket.say({ t: 'live', threadId: 't1', message: message('b', 'too early'), run })
    expect(seen).toEqual([])
    socket.say({ t: 'thread', thread: thread(message('a', 'one')) })
    socket.say({ t: 'live', threadId: 't1', message: null, run })
    socket.say({ t: 'live', threadId: 't1', message: message('b', 'tw'), run })
    socket.say({ t: 'live', threadId: 't1', message: message('b', 'two'), run })
    expect(texts(seen.at(-1))).toEqual(['one', 'two'])
    socket.say({ t: 'live', threadId: 't1', message: null, run: { ...run, status: 'done' } })
    expect(seen.at(-1)?.activeRun).toBeNull()
  })
  it('reconnects without losing or repeating a message', async () => {
    const first = await connected()
    watch()
    first.say({ t: 'thread', thread: thread(message('a', 'one')) })
    first.say({ t: 'live', threadId: 't1', message: message('b', 'tw'), run })
    first.hangUp(1001)
    await vi.advanceTimersByTimeAsync(1000)
    const second = FakeSocket.last
    expect(second).not.toBe(first)
    second.open()
    expect(second.sent).toEqual(['{"t":"watch","threadId":"t1"}'])
    expect(new Set(topics())).toEqual(new Set(['session', 'members', 'workspace', 'roadmap', 'ai', 'figma', 'forms', 'submissions', 'templates', 'projects', 'publishing', 'threads', 'trash']))
    // Written while the connection was down.
    second.say({ t: 'thread', thread: thread(message('a', 'one'), message('b', 'two'), message('c', 'thr')) })
    second.say({ t: 'live', threadId: 't1', message: message('c', 'three'), run })
    expect(texts(seen.at(-1))).toEqual(['one', 'two', 'three'])
  })
  it('watches once for several screens, and stops with the last one', async () => {
    const socket = await connected()
    const stop = watch()
    socket.say({ t: 'thread', thread: thread(message('a', 'one')) })
    const second: ThreadDetail[] = []
    const stopSecond = api.threads.watch('t1', (t) => second.push(t))
    expect(texts(second[0])).toEqual(['one'])
    stop()
    expect(socket.sent).toHaveLength(1)
    stopSecond()
    stopSecond()
    expect(socket.sent.slice(1)).toEqual(['{"t":"unwatch","threadId":"t1"}'])
    socket.say({ t: 'live', threadId: 't1', message: message('a', 'late'), run })
    expect(second).toHaveLength(1)
  })
  const ask = '{"t":"watch","threadId":"t1"}'
  it('follows a thread again when it comes back', async () => {
    const socket = await connected()
    const stop = watch()
    socket.say({ t: 'gone', threadId: 't1' })
    expect(events).toEqual([{ topic: 'threads', id: 't1' }])
    socket.say({ t: 'change', topic: 'forms', id: 'f1' })
    expect(socket.sent).toEqual([ask])
    socket.say({ t: 'change', topic: 'projects', id: 'p1' })
    expect(socket.sent).toEqual([ask, ask])
    // Still gone: nobody has to hear that twice.
    events = []
    socket.say({ t: 'gone', threadId: 't1' })
    expect(events).toEqual([])
    socket.say({ t: 'change', topic: 'projects', id: 'p1' })
    socket.say({ t: 'thread', thread: thread(message('a', 'one')) })
    socket.say({ t: 'live', threadId: 't1', message: message('b', 'two'), run })
    expect(texts(seen.at(-1))).toEqual(['one', 'two'])
    socket.say({ t: 'change', topic: 'projects', id: 'p1' })
    expect(socket.sent).toEqual([ask, ask, ask])
    stop()
    expect(socket.sent.at(-1)).toBe('{"t":"unwatch","threadId":"t1"}')
  })
  it('asks for a thread that was gone after a reconnect', async () => {
    const socket = await connected()
    watch()
    socket.say({ t: 'gone', threadId: 't1' })
    socket.hangUp()
    await vi.advanceTimersByTimeAsync(1000)
    FakeSocket.last.open()
    expect(FakeSocket.last.sent).toEqual([ask])
  })
})

describe('connection', () => {
  it('says once that the server is back, but not for the first connection', async () => {
    const back = vi.fn()
    const stop = onReconnect(back)
    const socket = await connected()
    expect(back).not.toHaveBeenCalled()
    socket.hangUp()
    await vi.advanceTimersByTimeAsync(1000)
    expect(back).not.toHaveBeenCalled()
    FakeSocket.last.open()
    expect(back).toHaveBeenCalledTimes(1)
    stop()
  })
  it('waits longer after each failure, and not at all when the network returns', async () => {
    await api.auth.me()
    const gaps: number[] = []
    for (let i = 0; i < 8; i++) {
      const before = Date.now()
      const opened = FakeSocket.all.length
      FakeSocket.last.hangUp()
      while (FakeSocket.all.length === opened) await vi.advanceTimersByTimeAsync(100)
      gaps.push(Date.now() - before)
    }
    expect(gaps[0]).toBeLessThanOrEqual(1100)
    expect(gaps[4]).toBeGreaterThanOrEqual(8000)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(30_100)
    FakeSocket.last.hangUp()
    const opened = FakeSocket.all.length
    window.dispatchEvent(new Event('online'))
    expect(FakeSocket.all).toHaveLength(opened + 1)
  })
  it('replaces a connection that doesn’t answer a ping', async () => {
    const socket = await connected()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(socket.sent).toEqual(['{"t":"ping"}'])
    socket.say({ t: 'pong' })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(FakeSocket.all).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(socket.closed).toBe(true)
    expect(FakeSocket.all).toHaveLength(2)
  })
})

describe('Codex sign-in', () => {
  const connection = { provider: 'codex', status: 'connected' }
  it('asks again until the code is approved, also after a short break', async () => {
    const replies = [null, refuse(500, 'network'), null, connection]
    answers['ai.pollCodexSignIn'] = () => replies.shift()
    const result = api.ai.waitForCodexSignIn()
    await vi.advanceTimersByTimeAsync(5000)
    expect(await result).toEqual(connection)
    expect(count('ai.pollCodexSignIn')).toBe(4)
    expect(topics()).toEqual(['ai'])
  })
  const hang: Answer = (_args, init) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))
  it('cancels on the server when it is aborted', async () => {
    answers['ai.pollCodexSignIn'] = hang
    const abort = new AbortController()
    const result = api.ai.waitForCodexSignIn(abort.signal)
    const failed = expect(result).rejects.toMatchObject({ code: 'expired' })
    abort.abort()
    await failed
    await vi.advanceTimersByTimeAsync(10)
    expect(count('ai.cancelCodexSignIn')).toBe(1)
  })
  it('doesn’t cancel a sign-in that is being waited for again', async () => {
    answers['ai.pollCodexSignIn'] = hang
    const abort = new AbortController()
    api.ai.waitForCodexSignIn(abort.signal).catch(() => undefined)
    abort.abort()
    void api.ai.waitForCodexSignIn()
    await vi.advanceTimersByTimeAsync(10)
    expect(count('ai.cancelCodexSignIn')).toBe(0)
  })
})
