import { ApiError, type AiConnection } from '@pageflow/shared'
import type { AiProvider, ToolContent, TurnInput, TurnOutcome } from '../src/ai/contract'

/** What a script can do in one turn. Everything throws once the turn was stopped. */
export interface FakeTurn {
  input: TurnInput
  signal: AbortSignal
  /** Streams text word by word. Each call is a paragraph of its own. */
  say: (text: string, o?: { delayMs?: number }) => Promise<void>
  /** Calls one of our tools, as the model would. */
  tool: (name: string, args?: unknown) => Promise<{ text: string; isError: boolean; content: ToolContent[] }>
  /** Something the provider does itself, such as a web search. */
  activity: (label: string, detail: string, ms?: number) => Promise<void>
  sleep: (ms: number) => Promise<void>
}
/** Plays the model. Returns an outcome, or nothing when all went well. */
export type FakeScript = (turn: FakeTurn) => void | TurnOutcome | Promise<void | TurnOutcome>

export interface FakeProvider extends AiProvider {
  /** Used by the next turn. */
  script: FakeScript
  /** What every turn was asked. */
  readonly turns: TurnInput[]
  /** Turns whose process is still alive. */
  readonly alive: number
  setConnection: (patch: Partial<AiConnection>) => void
}

const plain = { efforts: [], defaultEffort: null, fastMode: false, more: false }
const MODELS = {
  claude: [
    { id: 'claude-opus', provider: 'claude', isDefault: true, label: 'Claude Opus', description: 'Best for writing and bigger changes', efforts: ['low', 'medium', 'high'], defaultEffort: 'high', fastMode: true, more: false },
    { ...plain, id: 'claude-sonnet', provider: 'claude', isDefault: false, label: 'Claude Sonnet', description: 'Faster, for small edits' },
  ],
  codex: [{ ...plain, id: 'codex-default', provider: 'codex', isDefault: false, label: 'Codex', description: 'Uses the ChatGPT subscription' }],
}
class Stopped extends Error {}

/**
 * An AI without a model, for tests on every level. Pass it as `providers` to `setup` or
 * `createCore`. The connection changes through the normal sign-in methods: any code or
 * token that has the right form works, and Codex is approved on the first poll.
 */
export function createFakeProvider(o: { id?: 'claude' | 'codex'; script?: FakeScript; connected?: boolean; /** Plays a process that only ends when it is killed. */ stubborn?: boolean } = {}): FakeProvider {
  const { id = 'claude', stubborn = false } = o
  const name = id === 'claude' ? 'Claude' : 'Codex'
  const signedOut: AiConnection = { provider: id, name, status: 'disconnected', account: null, plan: null, connectedAt: null, resetsAt: null }
  const signedIn = (plan: string): AiConnection => ({ provider: id, name, status: 'connected', account: 'owner@example.com', plan, connectedAt: new Date().toISOString(), resetsAt: null })
  let connection = o.connected === false ? signedOut : signedIn(id === 'claude' ? 'Claude Max' : 'ChatGPT Plus')
  let started = false
  let sessions = 0
  let answers = 0
  let alive = 0
  const turns: TurnInput[] = []

  const provider: FakeProvider = {
    id,
    name,
    script: o.script ?? ((turn) => turn.say('Done.')),
    turns,
    get alive() {
      return alive
    },
    setConnection: (patch) => void (connection = { ...connection, ...patch }),
    models: () => MODELS[id],
    limits: () => ({ provider: id, windows: [{ id: 'session', label: 'Session', usedPercent: 35, resetsAt: null, planWide: true }], checkedAt: connection.connectedAt, problem: null }),
    discover: () => Promise.resolve(),
    connection: () => connection,
    refresh: () => Promise.resolve(connection),
    startTurn(input) {
      turns.push(input)
      alive++
      const abort = new AbortController()
      const { signal } = abort
      const check = () => {
        if (signal.aborted) throw new Stopped()
      }
      const sleep = (ms: number) =>
        new Promise<void>((resolve, reject) => {
          const stop = () => {
            clearTimeout(timer)
            reject(new Stopped())
          }
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', stop)
            resolve()
          }, ms)
          if (signal.aborted) stop()
          else signal.addEventListener('abort', stop, { once: true })
        })
      const turn: FakeTurn = {
        input,
        signal,
        sleep,
        async say(text, { delayMs = 0 } = {}) {
          const messageId = `answer-${++answers}`
          for (const word of text.match(/\S+\s*/g) ?? []) {
            check()
            input.onEvent({ type: 'text', messageId, text: word })
            if (delayMs) await sleep(delayMs)
          }
        },
        async tool(name, args = {}) {
          check()
          const tool = input.tools.find((t) => t.name === name)
          if (!tool) throw new Error(`This run has no tool called ${name}.`)
          const result = await tool.call(args)
          check()
          return { ...result, text: result.content.map((c) => (c.type === 'text' ? c.text : '[image]')).join('\n') }
        },
        async activity(label, detail, ms = 0) {
          const event = { type: 'activity' as const, id: `activity-${++answers}`, label, detail }
          input.onEvent({ ...event, done: false })
          await sleep(ms)
          input.onEvent({ ...event, done: true })
        },
      }
      const play = async (): Promise<TurnOutcome> => {
        // A real process needs a moment too. Nothing is reported before `startTurn` has returned.
        await sleep(0)
        input.onEvent({ type: 'session', sessionId: input.resumeSessionId ?? `fake-session-${++sessions}` })
        return (await provider.script(turn)) ?? { status: 'done', usage: { inputTokens: 10, outputTokens: 5, turns: 1 } }
      }
      const done = play()
        .catch((err: unknown): TurnOutcome => (err instanceof Stopped ? { status: 'interrupted' } : { status: 'failed', error: { code: 'crashed', message: err instanceof Error ? err.message : String(err) } }))
        .finally(() => alive--)
      return {
        interrupt: () => {
          if (!stubborn) abort.abort()
          return Promise.resolve()
        },
        kill: () => abort.abort(),
        done,
      }
    },
    signOut: () => {
      connection = signedOut
      return Promise.resolve()
    },
    stop: () => Promise.resolve(),
  }
  if (id === 'claude')
    provider.claude = {
      start: () => {
        started = true
        return Promise.resolve({ url: 'https://claude.ai/oauth/authorize?fake=1' })
      },
      complete: () => {
        if (!started) return Promise.reject(new ApiError('expired', 'This sign-in has expired. Start again.'))
        started = false
        return Promise.resolve((connection = signedIn('Claude Max')))
      },
      saveToken: () => Promise.resolve((connection = { ...signedIn('Setup token'), account: null })),
    }
  else
    provider.codex = {
      start: () => {
        started = true
        return Promise.resolve({ verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'FAKE-CODE', expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() })
      },
      poll: () => {
        if (!started) return Promise.reject(new ApiError('expired', 'Sign-in was cancelled.'))
        started = false
        return Promise.resolve((connection = signedIn('ChatGPT Plus')))
      },
      cancel: () => void (started = false),
    }
  return provider
}
