import { ApiError, WS_PATH, type ApiClient, type ChangeEvent, type FileAnswer, type Topic, type User } from '@pageflow/shared'
import type { RpcMethod } from '@pageflow/shared/rpc'
import { reconnected } from '@/lib/reconnect'
import { CHANGES, TOPICS } from './changes'
import { callServer, upload, type Call } from './rpc'
import { LiveSocket } from './socket'

/** Long enough for the server's own announcement to arrive first. */
const ANNOUNCE_MS = 60
const POLL_RETRY_MS = 3000
const POLL_RETRIES = 5

/** The methods of one group that are a single call to the server. The others need an implementation here. */
type Groups = { [G in keyof ApiClient as ApiClient[G] extends (...a: never[]) => unknown ? never : G]: ApiClient[G] }
type Own<G extends keyof Groups> = { [N in keyof Groups[G] as N extends string ? (`${G}.${N}` extends RpcMethod ? never : N) : never]: Groups[G][N] } & Partial<Groups[G]>

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Talks to the Pageflow server. Create it once: it owns the socket. */
export function createHttpClient(): ApiClient {
  const listeners = new Set<(event: ChangeEvent) => void>()
  const heard = new Map<Topic, number>()
  const emit = (event: ChangeEvent) => {
    for (const listener of [...listeners]) listener(event)
  }

  // ── Who is signed in ──────────────────────────────────────────────────────
  /** `checking`: something suggests that the session ended, and `auth.me` will tell. */
  let session: 'unknown' | 'in' | 'out' | 'checking' = 'unknown'
  /** Counts changes of session, so an answer from before one doesn't count after it. */
  let era = 0
  const tabs = new BroadcastChannel('pageflow-session')

  const socket = new LiveSocket(`${location.origin.replace(/^http/, 'ws')}${WS_PATH}`, {
    change(event) {
      heard.set(event.topic, performance.now())
      emit(event)
    },
    resync() {
      TOPICS.forEach((topic) => emit({ topic, id: null }))
      reconnected()
    },
    ended: () => doubt(),
    // A refused connection looks like a broken one. Only `auth.me` knows whether the session is over.
    refused: () =>
      void callServer('auth.me', []).then(
        (user) => user === null && doubt(),
        () => undefined,
      ),
  })

  /** The UI asks `auth.me` again, and goes to sign-in when nobody is signed in. */
  function doubt(): void {
    if (session !== 'in') return
    session = 'checking'
    emit({ topic: 'session', id: null })
  }
  function settle(user: User | null): void {
    session = user ? 'in' : 'out'
    if (user) socket.start()
    else socket.stop()
  }
  /** This tab signed in or out. */
  function changed(user: User | null): void {
    era += 1
    // A socket belongs to one session.
    socket.stop()
    settle(user)
    tabs.postMessage('changed')
  }
  tabs.onmessage = () => {
    era += 1
    // It belongs to the old session. `auth.me` starts a new one if somebody is signed in.
    socket.stop()
    session = 'checking'
    emit({ topic: 'session', id: null })
  }

  // ── Calls ─────────────────────────────────────────────────────────────────
  /** Unless the server already said so. */
  function announce(topics: readonly Topic[], since: number): void {
    setTimeout(() => {
      for (const topic of topics) if ((heard.get(topic) ?? -1) < since) emit({ topic, id: null })
    }, ANNOUNCE_MS)
  }
  const call: Call = async (method, args, signal) => {
    const since = performance.now()
    try {
      const result = await callServer(method, args, signal)
      const topics = CHANGES[method]
      if (topics && !(method === 'ai.pollCodexSignIn' && result === null)) announce(topics, since)
      return result
    } catch (error) {
      if (error instanceof ApiError && error.code === 'unauthenticated') doubt()
      throw error
    }
  }
  /** Every method of a group, as a call with the same name. */
  function group<G extends keyof Groups>(name: G, own: Own<G>): Groups[G] {
    const methods = new Map<string, unknown>(Object.entries(own))
    return new Proxy({} as Groups[G], {
      get(_target, key) {
        if (typeof key !== 'string') return undefined
        if (!methods.has(key)) methods.set(key, (...args: unknown[]) => call(`${name}.${key}` as RpcMethod, args as never))
        return methods.get(key)
      },
    })
  }

  async function signsIn(request: Promise<User>): Promise<User> {
    const user = await request
    changed(user)
    return user
  }

  // ── Codex sign-in ─────────────────────────────────────────────────────────
  let waiting = 0
  let cancelling: Promise<unknown> = Promise.resolve()
  function cancelCodexSoon(): void {
    // React starts effects twice in development. The second wait must not lose its sign-in to the first.
    setTimeout(() => {
      if (waiting === 0) cancelling = call('ai.cancelCodexSignIn', []).catch(() => undefined)
    })
  }
  async function waitForCodex(signal?: AbortSignal) {
    const cancelled = () => new ApiError('expired', 'Sign-in was cancelled.')
    let failures = 0
    waiting += 1
    try {
      for (;;) {
        if (signal?.aborted) throw cancelled()
        try {
          const connection = await call('ai.pollCodexSignIn', [], signal)
          if (connection) return connection
          failures = 0
        } catch (error) {
          if (signal?.aborted) throw cancelled()
          // People wait for minutes, so a short break in the connection isn't the end.
          if (!(error instanceof ApiError) || error.code !== 'network' || ++failures > POLL_RETRIES) throw error
          await pause(POLL_RETRY_MS)
        }
      }
    } finally {
      waiting -= 1
      if (signal?.aborted) cancelCodexSoon()
    }
  }

  return {
    auth: group('auth', {
      async me() {
        const asked = era
        try {
          const user = await callServer('auth.me', [])
          if (asked === era) settle(user)
          return user
        } catch (error) {
          // Nothing learned. If the session is over, the socket will be refused and ask again.
          if (asked === era && session === 'checking') {
            session = 'in'
            socket.start()
          }
          throw error
        }
      },
      signIn: (input) => signsIn(call('auth.signIn', [input])),
      createOwner: (input) => signsIn(call('auth.createOwner', [input])),
      resetPassword: (input) => signsIn(call('auth.resetPassword', [input])),
      acceptInvite: (input) => signsIn(call('auth.acceptInvite', [input])),
      signInWithGoogle: ({ next = '/', invite } = {}) =>
        new Promise((_resolve, reject) => {
          // Back from Google with the browser's Back button, to this page as it was.
          window.addEventListener('pageshow', () => reject(new ApiError('expired', 'Google sign-in was cancelled.')), { once: true })
          location.assign(`/api/auth/google/start?${new URLSearchParams(invite ? { invite } : { next })}`)
        }),
      async signOut() {
        await call('auth.signOut', [])
        changed(null)
      },
    }),
    members: group('members', {}),
    workspace: group('workspace', {}),
    roadmap: group('roadmap', {}),
    ai: group('ai', {
      async startCodexSignIn() {
        // Or a late cancel would end the new one.
        await cancelling
        return call('ai.startCodexSignIn', [])
      },
      waitForCodexSignIn: waitForCodex,
    }),
    figma: group('figma', {}),
    forms: group('forms', {}),
    publicForms: group('publicForms', {
      upload: async (publicId, file) => (await upload(`/api/upload/form/${encodeURIComponent(publicId)}`, file)) as FileAnswer,
    }),
    templates: group('templates', {}),
    projects: group('projects', {}),
    publishing: group('publishing', {}),
    previews: group('previews', {}),
    threads: group('threads', { watch: (threadId, listener) => socket.watch(threadId, listener) }),
    media: group('media', {
      async upload(file) {
        try {
          return (await upload('/api/upload/media', file)) as { url: string }
        } catch (error) {
          if (error instanceof ApiError && error.code === 'unauthenticated') doubt()
          throw error
        }
      },
    }),
    search: group('search', {}),
    trash: group('trash', {}),
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
