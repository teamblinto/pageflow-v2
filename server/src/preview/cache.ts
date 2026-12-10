import type { Id } from '@pageflow/shared'
import { newId } from '../util'

/** Keeps what was used last, up to a number of entries and bytes. For results that can be made again. */
export class RecentCache<T> {
  readonly #entries = new Map<string, { value: T; bytes: number }>()
  #bytes = 0
  constructor(
    private readonly maxEntries: number,
    private readonly maxBytes: number,
    private readonly sizeOf: (value: T) => number,
  ) {}
  get(key: string, make: () => T): T {
    const found = this.#entries.get(key)
    const entry = found ?? this.#measure(make())
    if (found) this.#drop(key)
    this.#entries.set(key, entry)
    this.#bytes += entry.bytes
    for (const old of this.#entries.keys()) {
      if (this.#entries.size <= this.maxEntries && this.#bytes <= this.maxBytes) break
      this.#drop(old)
    }
    return entry.value
  }
  #measure(value: T) {
    return { value, bytes: this.sizeOf(value) }
  }
  #drop(key: string): void {
    this.#bytes -= this.#entries.get(key)?.bytes ?? 0
    this.#entries.delete(key)
  }
}

interface Held<T> {
  value: T
  userId: Id
  bytes: number
  expiresAt: number
}
export interface HoldLimits {
  perUser: { entries: number; bytes: number }
  bytes: number
}

/**
 * Pages that aren't saved anywhere else, for as long as their address works. Someone who
 * makes many only pushes out their own; when all are full, whoever holds the most gives way.
 */
export class HeldPages<T> {
  readonly #held = new Map<Id, Held<T>>()
  constructor(private readonly limits: HoldLimits) {}

  add(userId: Id, value: T, bytes: number, ttlMs: number): Id {
    this.removeExpired()
    const id = newId('pv')
    this.#held.set(id, { value, userId, bytes, expiresAt: Date.now() + ttlMs })
    const { perUser, bytes: all } = this.limits
    // The newest one always stays, or a large page could never be shown.
    const dropOldest = (of: Id): boolean => {
      const oldest = [...this.#held].find(([key, held]) => held.userId === of && key !== id)
      return oldest !== undefined && this.#held.delete(oldest[0])
    }
    for (let own = this.#use(userId); own.entries > perUser.entries || own.bytes > perUser.bytes; own = this.#use(userId)) if (!dropOldest(userId)) break
    while (this.#total() > all) {
      const users = [...new Set([...this.#held.values()].map((held) => held.userId))].sort((a, b) => this.#use(b).bytes - this.#use(a).bytes)
      if (!users.some(dropOldest)) break
    }
    return id
  }
  get(id: Id): T | null {
    const held = this.#held.get(id)
    return held && held.expiresAt > Date.now() ? held.value : null
  }
  removeExpired(): void {
    for (const [id, held] of this.#held) if (held.expiresAt <= Date.now()) this.#held.delete(id)
  }
  #use(userId: Id): { entries: number; bytes: number } {
    const own = [...this.#held.values()].filter((held) => held.userId === userId)
    return { entries: own.length, bytes: own.reduce((sum, held) => sum + held.bytes, 0) }
  }
  #total(): number {
    return [...this.#held.values()].reduce((sum, held) => sum + held.bytes, 0)
  }
}
