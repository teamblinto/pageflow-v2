import { ApiError } from '@pageflow/shared'
import { assertOwner, type Actor } from '../http/context'
import { invalid } from '../http/errors'
import type { Api, Core } from '../services'
import { MAX_AGE_MS, MIN_AGE_MS } from './catalog'
import type { AiProvider } from './contract'
import { SAVED, type Providers } from './providers'
import type { RunQueue } from './queue'
import type { AiStore } from './store'

/** Shorter than the 30 seconds after which proxies give up on a request. */
const POLL_MS = 25_000

/** The AI connections of the workspace. Only the owner changes them. */
export function createAiService(s: Core, { store, queue, providers }: { store: AiStore; queue: RunQueue; providers: Providers }): Api<'ai'> {
  const { db, bus, audit } = s
  const connected = (actor: Actor, provider: AiProvider) =>
    db.tx(() => {
      audit.record(actor.userId, 'ai.connected', { kind: 'ai', id: provider.id })
      bus.change('ai')
      return provider.connection()
    })
  const signIn = <K extends 'claude' | 'codex'>(actor: Actor, id: K) => {
    assertOwner(actor)
    const provider = providers.get(id)
    const methods = provider[id]
    if (!methods) throw new Error(`The ${id} provider has no way to sign in.`)
    return { provider, methods: methods as NonNullable<AiProvider[K]> }
  }

  const discover = (maxAgeMs: number) => Promise.all(providers.all.map((p) => p.discover(maxAgeMs)))

  return {
    connections: () => providers.all.map((p) => p.connection()),
    models: async (actor, refresh = false) => {
      if (refresh && providers.allowed(actor)) await discover(MIN_AGE_MS)
      return providers.models(actor)
    },
    limits: async (actor, refresh = false) => {
      if (!providers.allowed(actor)) return []
      // What is known is shown at once. Something newer is announced.
      if (refresh) await discover(MIN_AGE_MS)
      else void discover(MAX_AGE_MS)
      return providers.all.filter((p) => p.connection().status !== 'disconnected').map((p) => p.limits())
    },
    usage: (actor) => {
      assertOwner(actor)
      return store.usage()
    },
    startClaudeSignIn: async (actor) => signIn(actor, 'claude').methods.start(),
    completeClaudeSignIn: async (actor, input) => {
      const { provider, methods } = signIn(actor, 'claude')
      const code = input.trim()
      if (code.length < 6) throw invalid({ code: 'That code didn’t work. Copy the whole code and try again.' })
      await methods.complete(code)
      return connected(actor, provider)
    },
    saveClaudeToken: async (actor, input) => {
      const { provider, methods } = signIn(actor, 'claude')
      const token = input.trim()
      if (!token.startsWith('sk-ant-oat')) throw invalid({ token: 'This isn’t a setup token. It starts with sk-ant-oat.' })
      await methods.saveToken(token)
      return connected(actor, provider)
    },
    startCodexSignIn: async (actor) => signIn(actor, 'codex').methods.start(),
    pollCodexSignIn: async (actor) => {
      const { provider, methods } = signIn(actor, 'codex')
      return (await methods.poll(POLL_MS)) && connected(actor, provider)
    },
    cancelCodexSignIn: (actor) => signIn(actor, 'codex').methods.cancel(),
    disconnect: async (actor, id) => {
      assertOwner(actor)
      const provider = providers.get(id)
      queue.stopProvider(id, new ApiError('ai_unavailable', `${provider.name} was disconnected, so this reply was stopped. ${SAVED}`))
      await provider.signOut()
      db.tx(() => {
        audit.record(actor.userId, 'ai.disconnected', { kind: 'ai', id })
        bus.change('ai')
      })
    },
  }
}
