import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { EgressProxy } from '../../egress'
import type { Core } from '../../services'
import { errorText } from '../../util'
import type { CliProvider } from '../cleanup'
import { Catalog, MAX_AGE_MS, MIN_AGE_MS, type Found } from '../catalog'
import { ConnectionState } from '../connection'
import { childEnv } from '../env'
import { hideSecrets } from '../secrets'
import { codexLimits, FALLBACK, mergeLimits, readModels } from './account'
import { AppServer, CodexUnavailable } from './appServer'
import { CodexAuth } from './auth'
import { json, list, text, type Json } from '../json'
import { startCodexTurn, threadIdOf } from './turn'

const HOSTS = ['openai.com', 'chatgpt.com']

/** Codex, paid by the owner's ChatGPT plan. `config` is for a test's own model. */
export function createCodex(s: Core, proxy: Pick<EgressProxy, 'urlFor'>, o: { config?: readonly string[] } = {}): CliProvider {
  const { config, log, bus } = s
  const home = config.ai.codexHome
  const state = new ConnectionState('codex', s, 'Codex')
  const env = async () => childEnv({ home: join(home, 'home'), proxyUrl: await proxy.urlFor('codex', HOSTS), set: { CODEX_HOME: home, CODEX_DISABLE_UPDATE_CHECK: '1', RUST_LOG: 'warn', NO_COLOR: '1' } })
  const server = new AppServer({ path: config.ai.codexPath ?? 'codex', home, cwd: join(config.homeDir, 'codex-work'), env, log, ...o })
  const auth = new CodexAuth({ server, home, state, log })

  /** By the id Codex gives them. `codex` is the plan's, and some models have an allowance of their own. */
  let limits: Record<string, Json> = {}
  const totals = new Map<string, number>()
  let model: Promise<string> | null = null
  /** Not installed, or not the version we know. A login from before doesn't help then. */
  let unavailable = false
  server.listen({
    notify: (method, p) => {
      if (method !== 'account/rateLimits/updated') return
      const update = json(p['rateLimits'])
      const id = text(update['limitId']) || 'codex'
      limits = { ...limits, [id]: mergeLimits(limits[id] ?? {}, update) }
      if (id === 'codex') catalog.observe(codexLimits(limits[id]!))
    },
    // The next process may belong to another account.
    exit: () => {
      limits = {}
      model = null
    },
  })
  /** The model OpenAI recommends for this account. */
  const recommended = async () => {
    const models = await readModels(server)
    const id = (models.find((m) => m.isDefault) ?? models[0])?.id
    if (!id) throw new Error('This account has no model')
    return id
  }
  const currentModel = () =>
    (model ??= recommended().catch((err: unknown) => {
      model = null
      throw err
    }))
  async function ask(): Promise<Found> {
    const [models, usage] = await Promise.allSettled([
      readModels(server),
      server.request('account/rateLimits/read'),
    ])
    for (const part of [models, usage]) if (part.status === 'rejected') log.warn('what Codex offers couldn’t be read', { err: hideSecrets(errorText(part.reason)) })
    if (usage.status === 'fulfilled') limits = Object.fromEntries(Object.entries({ codex: usage.value['rateLimits'], ...json(usage.value['rateLimitsByLimitId']) }).map(([id, v]) => [id, json(v)]))
    return { models: models.status === 'fulfilled' ? models.value : null, limits: usage.status === 'fulfilled' ? codexLimits(limits['codex'] ?? {}) : null }
  }
  const connection = () => (unavailable ? { ...state.get(), status: 'disconnected' as const, resetsAt: null } : state.get())

  const catalog: Catalog = new Catalog('codex', s, { connection, ask, fallback: FALLBACK })
  const discovered = <T>(answer: T): T => {
    void catalog.discover(0)
    return answer
  }

  return {
    id: 'codex',
    name: 'Codex',
    models: () => catalog.models(),
    limits: () => catalog.limits(),
    discover: (maxAgeMs) => catalog.discover(maxAgeMs),
    connection,
    async refresh() {
      // Nobody has signed in, so there is nothing to ask.
      if (state.get().status === 'disconnected' && !existsSync(join(home, 'auth.json'))) return connection()
      try {
        const login = await auth.login()
        unavailable = false
        return discovered(state.observe(login))
      } catch (err) {
        if (!(err instanceof CodexUnavailable)) throw err
        unavailable = true
        log.error('Codex can’t be used', { reason: err.message })
        bus.change('ai')
        return connection()
      }
    },
    startTurn(input) {
      const turn = startCodexTurn(input, { server, model: input.model === 'codex-default' ? currentModel : () => Promise.resolve(input.model), fastTier: catalog.models().find((m) => m.id === input.model)?.fastTier ?? null, limits: () => limits, totals, log })
      const done = turn.done.then((outcome) => {
        if (outcome.status === 'failed' && outcome.error.code === 'limit') state.limit(outcome.error.resetsAt ?? catalog.fullUntil())
        if (outcome.status === 'failed' && outcome.error.code === 'signed_out') state.expire()
        void catalog.discover(outcome.status === 'failed' ? MIN_AGE_MS : MAX_AGE_MS)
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
      poll: async (ms) => {
        const signedIn = await auth.poll(ms)
        return signedIn && discovered(signedIn)
      },
      cancel: () => auth.cancel(),
    },
    stop: async () => {
      state.stop()
      await server.stop()
      await catalog.idle()
    },
  }
}
