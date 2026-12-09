import type { Id, ServerMessage, Topic } from '@pageflow/shared'
import type { Db } from './db'

export type BusEvent =
  /** Something changed. `to` limits it to one member, for private chats. */
  | { kind: 'change'; topic: Topic; id: Id | null; to: Id | null }
  /** For sockets watching one thread. */
  | { kind: 'thread'; threadId: Id; message: Extract<ServerMessage, { t: 'thread' | 'live' | 'gone' }> }
  /** Closes sockets at once: one session, or everything a member has open. */
  | { kind: 'end'; session?: string; userId?: Id }

/** In-process events. A change announced inside a transaction goes out when it commits, or not at all. */
export class Bus {
  readonly #listeners = new Set<(event: BusEvent) => void>()
  constructor(private readonly db: Db) {}

  change(topic: Topic, id: Id | null = null, to: Id | null = null): void {
    this.#send({ kind: 'change', topic, id, to })
  }
  thread(threadId: Id, message: Extract<ServerMessage, { t: 'thread' | 'live' | 'gone' }>): void {
    this.#send({ kind: 'thread', threadId, message })
  }
  endSession(session: string): void {
    this.#send({ kind: 'end', session })
  }
  endUser(userId: Id): void {
    this.#send({ kind: 'end', userId })
  }
  on(listener: (event: BusEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }
  #send(event: BusEvent): void {
    this.db.afterCommit(() => {
      for (const listener of this.#listeners) listener(event)
    })
  }
}
