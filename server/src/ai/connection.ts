import type { AiConnection, ProviderId } from '@pageflow/shared'
import type { Core } from '../services'
import { HOUR, isPast, MINUTE, nowIso } from '../util'

interface Stored {
  connection: AiConnection
  /** When to try again after a limit. The provider doesn't always say when it resets. */
  retryAt: string | null
}
const UNKNOWN_RESET_MS = 30 * MINUTE

/** The last known state of a subscription. It survives a restart and holds no credentials. Every change is announced. */
export class ConnectionState {
  readonly #key: string
  readonly #none: AiConnection
  #timer: NodeJS.Timeout | undefined

  constructor(
    id: ProviderId,
    private readonly s: Pick<Core, 'db' | 'bus'>,
    name: string,
  ) {
    this.#key = `ai.connection.${id}`
    this.#none = { provider: id, name, status: 'disconnected', account: null, plan: null, connectedAt: null, resetsAt: null }
  }
  get(): AiConnection {
    const stored = this.s.db.setting<Stored>(this.#key)
    // One from before an update can lack the name.
    const connection = { ...this.#none, ...stored?.connection }
    const retryAt = stored?.retryAt ?? null
    return connection.status === 'limited' && (retryAt === null || isPast(retryAt)) ? { ...connection, status: 'connected', resetsAt: null } : connection
  }
  /** After a sign-in. */
  connect(who: Pick<AiConnection, 'account' | 'plan'>): AiConnection {
    return this.#save({ ...this.#none, ...who, status: 'connected', connectedAt: nowIso() })
  }
  disconnect(): AiConnection {
    return this.#save(this.#none)
  }
  expire(): AiConnection {
    const now = this.get()
    return now.status === 'disconnected' ? now : this.#save({ ...now, status: 'expired', resetsAt: null })
  }
  limit(resetsAt: string | null): AiConnection {
    const known = resetsAt !== null && !isPast(resetsAt) ? resetsAt : null
    const retryAt = known ?? new Date(Date.now() + UNKNOWN_RESET_MS).toISOString()
    clearTimeout(this.#timer)
    // Open pages show that it works again. A longer wait ends with the next thing somebody opens.
    this.#timer = setTimeout(() => this.s.bus.change('ai'), Math.min(Date.parse(retryAt) - Date.now() + 1000, 24 * HOUR)).unref()
    return this.#save({ ...this.get(), status: 'limited', resetsAt: known }, retryAt)
  }
  /**
   * What the command line program says about its login. It only knows that there is one, not
   * whether it still works, so it can't undo `expired` or `limited`.
   */
  observe(login: Pick<AiConnection, 'account' | 'plan'> | null): AiConnection {
    const now = this.get()
    if (!login) return this.expire()
    if (now.status === 'disconnected') return this.connect(login)
    return now.account === login.account && now.plan === login.plan ? now : this.#save({ ...now, ...login }, this.s.db.setting<Stored>(this.#key)?.retryAt)
  }
  stop(): void {
    clearTimeout(this.#timer)
  }
  #save(connection: AiConnection, retryAt: string | null = null): AiConnection {
    this.s.db.tx(() => {
      this.s.db.setSetting(this.#key, { connection, retryAt } satisfies Stored)
      this.s.bus.change('ai')
    })
    return connection
  }
}
