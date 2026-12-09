import { createPolicy, EgressProxy } from '../egress'
import type { Services } from '../services'
import { DAY } from '../util'
import { createClaude } from './claude'
import { cleanUp, type CliProvider } from './cleanup'
import { createCodex } from './codex'
import type { RunProfiles } from './contract'
import { createProfiles } from './profiles'
import { Providers } from './providers'
import { LIMITS, RunQueue, type RunLimits } from './queue'
import { createAiService } from './service'
import { AiStore } from './store'
import { createThreads } from './threads'

/** Everything AI. Tests pass their own profiles and shorter limits. */
export function createRuntime(s: Services, o: { profiles?: RunProfiles; limits?: Partial<RunLimits> } = {}) {
  const { db, log, lifecycle, config } = s
  const store = new AiStore(db)
  // Both start on first use, so nothing runs while the server is being put together.
  const proxy = new EgressProxy({ policy: createPolicy(config), log, port: config.ai.egressPort })
  const clis: CliProvider[] = s.providers ? [] : [createClaude(s, proxy), ...(config.ai.codex ? [createCodex(s, proxy)] : [])]
  const providers = new Providers(s.providers ?? clis, db)
  const queue = new RunQueue(s, { store, providers, profiles: o.profiles ?? createProfiles(s), limits: { ...LIMITS, ...o.limits } })

  const start = () => {
    queue.recover()
    // Asking a CLI takes seconds. Queued runs wait for that, the server doesn't.
    const checks = providers.all.map((p) => p.refresh().catch((err: unknown) => log.warn('the AI connection couldn’t be checked', { provider: p.id, err })))
    void Promise.all(checks).then(() => queue.open())
  }
  const stop = async () => {
    await queue.close()
    await Promise.all(providers.all.map((p) => p.stop()))
    await proxy.stop()
  }
  lifecycle.onStart('ai', start)
  lifecycle.onStop('ai', stop)
  lifecycle.every('old run events', DAY, () => void store.deleteOldEvents())
  // A deleted chat does this too. This is for purged projects and crashes.
  const clean = () => cleanUp(config.homeDir, store, clis)
  lifecycle.every('files of deleted chats', DAY, clean)

  return { start, stop, store, queue, providers, ai: createAiService(s, { store, queue, providers }), threads: createThreads(s, { store, queue, providers, cleanUp: clean }) }
}
