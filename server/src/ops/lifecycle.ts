import type { Logger } from '../log'

type Hook = () => void | Promise<void>

/** What modules run when the server starts, on a schedule and when it stops. */
export class Lifecycle {
  readonly #start: { name: string; fn: Hook }[] = []
  readonly #stop: { name: string; fn: Hook }[] = []
  readonly #jobs: { name: string; ms: number; fn: Hook }[] = []
  readonly #timers: NodeJS.Timeout[] = []
  #stopping = false
  constructor(private readonly log: Logger) {}

  /** Runs once the modules exist and before the first request. A failure stops the boot. */
  onStart(name: string, fn: Hook): void {
    this.#start.push({ name, fn })
  }
  /** Runs in reverse order, so what started last stops first. */
  onStop(name: string, fn: Hook): void {
    this.#stop.push({ name, fn })
  }
  /** Runs shortly after the start and then every `ms`. */
  every(name: string, ms: number, fn: Hook): void {
    this.#jobs.push({ name, ms, fn })
  }
  get stopping(): boolean {
    return this.#stopping
  }

  async start(): Promise<void> {
    for (const { fn } of this.#start) await fn()
    for (const { name, ms, fn } of this.#jobs) {
      const run = () => void Promise.resolve().then(fn).catch((err: unknown) => this.log.error('scheduled job failed', { job: name, err }))
      this.#timers.push(setTimeout(run, Math.min(ms, 10_000)).unref(), setInterval(run, ms).unref())
    }
  }
  /** Errors are logged and a hook that hangs is left behind, because the process ends anyway. */
  async stop(budgetMs = 25_000): Promise<void> {
    if (this.#stopping) return
    this.#stopping = true
    for (const timer of this.#timers) clearTimeout(timer)
    const deadline = Date.now() + budgetMs
    for (const { name, fn } of this.#stop.toReversed()) {
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('took too long')), Math.max(100, deadline - Date.now()))
      })
      try {
        await Promise.race([Promise.resolve().then(fn), late])
      } catch (err) {
        this.log.error('stop hook failed', { hook: name, err })
      } finally {
        clearTimeout(timer)
      }
    }
  }
}
