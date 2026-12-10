import type { AiConnection, AiLimits, LimitWindow } from '@pageflow/shared'
import type { Core } from '../services'
import { errorText, isPast, MINUTE, nowIso } from '../util'
import type { KnownModel } from './contract'
import { hideSecrets } from './secrets'

/** What an account answered. Null means that a part couldn't be read. */
export interface Found {
  models: KnownModel[] | null
  limits: LimitWindow[] | 'unsupported' | null
}
interface StoredLimits extends Omit<AiLimits, 'provider'> {
  /** The sign-in they belong to. */
  login: string
}

/** How old an answer may be when nobody asks for a new one, and when somebody does. */
export const MAX_AGE_MS = 5 * MINUTE
export const MIN_AGE_MS = MINUTE / 2

/** After its reset a window starts again, and nobody has said yet how much of it is used. */
const outdated = (w: LimitWindow) => w.resetsAt !== null && isPast(w.resetsAt)

/**
 * What a subscription offers and how much of it is used, as its CLI last said. Asking starts a
 * process, so there is one question at a time and what it found survives a restart.
 */
export class Catalog {
  readonly #modelsKey: string
  readonly #limitsKey: string
  #asked: { login: string; at: number } | null = null
  #job: { login: string; done: Promise<void> } | null = null

  constructor(
    private readonly id: string,
    private readonly s: Pick<Core, 'db' | 'bus' | 'log'>,
    private readonly o: {
      connection: () => AiConnection
      ask: () => Promise<Found>
      /** What works without knowing the account's models. */
      fallback: KnownModel[]
    },
  ) {
    this.#modelsKey = `ai.models.${id}`
    this.#limitsKey = `ai.limits.${id}`
  }

  /** They stay after a new sign-in until that account has answered, so a chat can go on at once. */
  models(): KnownModel[] {
    return this.s.db.setting<KnownModel[]>(this.#modelsKey) ?? this.o.fallback
  }
  limits(): AiLimits {
    const { windows, checkedAt, problem } = this.#limits()
    return { provider: this.id, windows: windows.filter((w) => !outdated(w)), checkedAt, problem }
  }
  /** When all plan-wide windows that are used up have started again. Null when that isn't known. */
  fullUntil(): string | null {
    const full = this.limits().windows.filter((w) => w.planWide && w.usedPercent >= 100).map((w) => w.resetsAt)
    return full.includes(null) ? null : (full.sort().at(-1) ?? null)
  }

  /** Asks when the last answer is older than this. Never rejects: what was known stays. */
  discover(maxAgeMs: number): Promise<void> {
    const { status } = this.o.connection()
    if (status === 'disconnected' || status === 'expired') return Promise.resolve()
    const login = this.#login()
    if (this.#job?.login === login) return this.#job.done
    const age = this.#asked?.login === login ? Date.now() - this.#asked.at : Infinity
    if (age < (this.#limits().windows.some(outdated) ? Math.min(maxAgeMs, MIN_AGE_MS) : maxAgeMs)) return Promise.resolve()
    const before = this.#job?.done ?? Promise.resolve()
    const job = {
      login,
      done: before
        .then(() => this.#ask(login))
        .catch((err: unknown) => this.s.log.error('what an AI offers couldn’t be stored', { provider: this.id, err }))
        .then(() => {
          if (this.#job === job) this.#job = null
        }),
    }
    this.#job = job
    return job.done
  }
  /** Numbers that came with a reply. They replace what was known of the same windows. */
  observe(windows: LimitWindow[]): void {
    if (!windows.length) return
    const known = this.#limits()
    const all = [...new Map([...known.windows, ...windows].map((w) => [w.id, w])).values()]
    // The others are as old as they were.
    this.#saveLimits(all.length === windows.length ? { ...known, windows: all, checkedAt: nowIso(), problem: null } : { ...known, windows: all })
  }
  /** Resolves when no process is left. */
  async idle(): Promise<void> {
    await this.#job?.done
  }

  async #ask(login: string): Promise<void> {
    const found = await this.o.ask().catch((err: unknown): Found => {
      this.s.log.warn('the AI’s models and limits couldn’t be read', { provider: this.id, err: hideSecrets(errorText(err)) })
      return { models: null, limits: null }
    })
    // Somebody else signed in, or out, while it was answering.
    if (login !== this.#login()) return
    this.#asked = { login, at: Date.now() }
    const { models, limits } = found
    if (models?.length && JSON.stringify(models) !== JSON.stringify(this.s.db.setting(this.#modelsKey))) this.#save(this.#modelsKey, models)
    const known = this.#limits()
    if (Array.isArray(limits)) this.#saveLimits({ login, windows: limits, checkedAt: nowIso(), problem: limits.length ? null : 'unsupported' })
    // A login that may not ask still gets numbers with its replies.
    else if (limits === 'unsupported') {
      const windows = known.windows.filter((w) => !outdated(w))
      this.#saveLimits({ ...known, windows, problem: windows.length ? null : 'unsupported' })
    }
    else this.#saveLimits({ ...known, problem: 'failed' })
  }

  #login(): string {
    const { account, connectedAt } = this.o.connection()
    return `${connectedAt} ${account}`
  }
  #limits(): StoredLimits {
    const login = this.#login()
    const stored = this.s.db.setting<StoredLimits>(this.#limitsKey)
    return stored?.login === login ? stored : { login, windows: [], checkedAt: null, problem: null }
  }
  #saveLimits(limits: StoredLimits): void {
    const { windows, problem } = this.#limits()
    const same = JSON.stringify([windows, problem]) === JSON.stringify([limits.windows, limits.problem])
    this.#save(this.#limitsKey, limits, !same)
  }
  #save(key: string, value: unknown, announce = true): void {
    this.s.db.tx(() => {
      this.s.db.setSetting(key, value)
      if (announce) this.s.bus.change('ai')
    })
  }
}
