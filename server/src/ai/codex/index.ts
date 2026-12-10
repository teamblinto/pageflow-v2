import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { EgressProxy } from '../../egress'
import type { Core } from '../../services'
import type { CliProvider } from '../cleanup'
import { ConnectionState } from '../connection'
import { childEnv } from '../env'
import { AppServer, CodexUnavailable } from './appServer'
import { CodexAuth } from './auth'
import { json, list, text, type Json } from './json'
import { defaultModel, startCodexTurn, threadIdOf } from './turn'

const HOSTS = ['openai.com', 'chatgpt.com']

/** Codex, paid by the owner's ChatGPT plan. `config` is for a test's own model. */
export function createCodex(s: Core, proxy: Pick<EgressProxy, 'urlFor'>, o: { config?: readonly string[] } = {}): CliProvider {
  const { config, log, bus } = s
  const home = config.ai.codexHome
  const state = new ConnectionState('codex', s)
  const env = async () => childEnv({ home: join(home, 'home'), proxyUrl: await proxy.urlFor('codex', HOSTS), set: { CODEX_HOME: home, CODEX_DISABLE_UPDATE_CHECK: '1', RUST_LOG: 'warn', NO_COLOR: '1' } })
  const server = new AppServer({ path: config.ai.codexPath ?? 'codex', home, cwd: join(config.homeDir, 'codex-work'), env, log, ...o })
  const auth = new CodexAuth({ server, home, state, log })

  let limits: Json = {}
  let model: Promise<string> | null = null
  /** Not installed, or not the version we know. A login from before doesn't help then. */
  let unavailable = false
  server.listen({
    notify: (method, p) => {
      if (method === 'account/rateLimits/updated') limits = json(p['rateLimits'])
    },
    // The next process may belong to another account.
    exit: () => {
      limits = {}
      model = null
    },
  })
  const currentModel = () =>
    (model ??= defaultModel(server).catch((err: unknown) => {
      model = null
      throw err
    }))
  const connection = () => (unavailable ? { ...state.get(), status: 'disconnected' as const, resetsAt: null } : state.get())

  return {
    id: 'codex',
    name: 'Codex',
    models: () => [{ id: 'codex-default', provider: 'codex', isDefault: false, label: 'Codex', description: 'Uses the ChatGPT subscription' }],
    connection,
    async refresh() {
      // Nobody has signed in, so there is nothing to ask.
      if (state.get().status === 'disconnected' && !existsSync(join(home, 'auth.json'))) return connection()
      try {
        const login = await auth.login()
        unavailable = false
        return state.observe(login)
      } catch (err) {
        if (!(err instanceof CodexUnavailable)) throw err
        unavailable = true
        log.error('Codex can’t be used', { reason: err.message })
        bus.change('ai')
        return connection()
      }
    },
    startTurn(input) {
      const turn = startCodexTurn(input, { server, model: currentModel, limits: () => limits, log })
      const done = turn.done.then((outcome) => {
        if (outcome.status === 'failed' && outcome.error.code === 'limit') state.limit(outcome.error.resetsAt ?? null)
        if (outcome.status === 'failed' && outcome.error.code === 'signed_out') state.expire()
        return outcome
      })
      return { ...turn, done }
    },
    signOut: () => auth.signOut(),
    async deleteSessions({ sessionIds }) {
      if (!existsSync(join(home, 'sessions'))) return
      const keep = new Set(sessionIds.map(threadIdOf))
      const old: string[] = []
      let cursor: unknown = null
      do {
        const page = await server.request('thread/list', { cursor, limit: 100, modelProviders: [] })
        old.push(...list(page['data']).map((t) => text(json(t)['id'])).filter((id) => !keep.has(id)))
        cursor = page['nextCursor'] ?? null
      } while (cursor !== null)
      for (const threadId of old) await server.request('thread/delete', { threadId })
    },
    codex: {
      async start() {
        const signIn = await auth.start()
        // It may have been installed since the server started.
        unavailable = false
        return signIn
      },
      poll: (ms) => auth.poll(ms),
      cancel: () => auth.cancel(),
    },
    stop: async () => {
      state.stop()
      await server.stop()
    },
  }
}
