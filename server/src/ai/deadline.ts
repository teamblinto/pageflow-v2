/** Reports a run that takes too long or has gone quiet. Time spent waiting for a person doesn't count. */
export class Deadline {
  #left: number
  #since: number | null = null
  #wall: NodeJS.Timeout | undefined
  #idle: NodeJS.Timeout | undefined

  constructor(
    private readonly o: { wallMs: number; idleMs: number },
    private readonly late: (why: 'wall' | 'idle') => void,
  ) {
    this.#left = o.wallMs
  }
  run(): void {
    if (this.#since !== null) return
    this.#since = Date.now()
    this.#wall = setTimeout(() => this.late('wall'), Math.max(0, this.#left))
    this.#idle = setTimeout(() => this.late('idle'), this.o.idleMs)
  }
  /** Something happened. */
  beat(): void {
    if (this.#since !== null) this.#idle?.refresh()
  }
  pause(): void {
    if (this.#since === null) return
    this.#left -= Date.now() - this.#since
    this.#since = null
    clearTimeout(this.#wall)
    clearTimeout(this.#idle)
  }
}
