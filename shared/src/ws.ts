import type { ChangeEvent, Id, Message, Run, ThreadDetail } from './types'

/**
 * Messages on `/api/ws`. A socket belongs to one session. `change` events say what to
 * refetch. A watched thread starts with a full snapshot, so a client that was away
 * misses nothing, and then sends only the message being written.
 */
export const WS_PATH = '/api/ws'
/** Close code when the session ended. Don't reconnect; ask who is signed in. */
export const WS_SESSION_ENDED = 4401

export type ClientMessage = { t: 'watch'; threadId: Id } | { t: 'unwatch'; threadId: Id } | { t: 'ping' }

export type ServerMessage =
  | ({ t: 'change' } & ChangeEvent)
  /** Replaces everything known about the thread. Sent on `watch` and when a run starts, waits or ends. */
  | { t: 'thread'; thread: ThreadDetail }
  /** The message a run is writing. Replace or append it by id. `message` is null before the first word. */
  | { t: 'live'; threadId: Id; message: Message | null; run: Run }
  /** The thread doesn't exist or isn't yours. */
  | { t: 'gone'; threadId: Id }
  | { t: 'pong' }
