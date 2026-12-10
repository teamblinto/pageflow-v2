import { WS_SESSION_ENDED, type ChangeEvent, type ClientMessage, type Id, type Message, type Run, type ServerMessage, type ThreadDetail } from '@pageflow/shared'

const MAX_DELAY_MS = 30_000
/** Quiet for this long: ask whether the server is still there. */
const PING_MS = 25_000
const PONG_MS = 8_000
/** A connection that takes longer than this to open may have missed a change since the screen loaded. */
const GAP_MS = 2_000

type Listener = (thread: ThreadDetail) => void
interface Watched {
  listeners: Set<Listener>
  /** The last state from this connection. Null until its first snapshot. */
  thread: ThreadDetail | null
  /** The server doesn't send this thread now. It can come back, for example with a restored project. */
  gone: boolean
}

export interface SocketEvents {
  change: (event: ChangeEvent) => void
  /** Connected after a gap. Anything may have changed. */
  resync: () => void
  /** The server ended this session. The socket stays closed until `start`. */
  ended: () => void
  /** The connection was refused or the server can't be reached. The browser doesn't say which. */
  refused: () => void
}

const ACTIVE = new Set<Run['status']>(['queued', 'running', 'waiting'])

/** The message being written replaces its earlier version, or is new. */
function withLive(thread: ThreadDetail, message: Message | null, run: Run): ThreadDetail {
  const at = message ? thread.messages.findIndex((m) => m.id === message.id) : -1
  const messages = !message ? thread.messages : at < 0 ? [...thread.messages, message] : thread.messages.with(at, message)
  return { ...thread, messages, lastRun: run, activeRun: ACTIVE.has(run.status) ? run : null }
}

/** The one connection for live updates. It repairs itself for as long as it's wanted. */
export class LiveSocket {
  #socket: WebSocket | null = null
  #wanted = false
  #open = false
  #failures = 0
  /** Updates were missed since `start`. */
  #missed = false
  #retry: ReturnType<typeof setTimeout> | undefined
  #heartbeat: ReturnType<typeof setTimeout> | undefined
  readonly #watched = new Map<Id, Watched>()

  constructor(
    private readonly url: string,
    private readonly on: SocketEvents,
  ) {
    window.addEventListener('online', this.#wake)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.#wake()
    })
  }

  start(): void {
    if (this.#wanted) return
    this.#wanted = true
    this.#failures = 0
    this.#missed = false
    this.#connect()
  }
  stop(): void {
    this.#wanted = false
    this.#drop()
  }

  watch(threadId: Id, listener: Listener): () => void {
    let entry = this.#watched.get(threadId)
    if (!entry) {
      entry = { listeners: new Set(), thread: null, gone: false }
      this.#watched.set(threadId, entry)
      this.#send({ t: 'watch', threadId })
    }
    const watched = entry
    watched.listeners.add(listener)
    if (watched.thread) listener(watched.thread)
    return () => {
      if (!watched.listeners.delete(listener) || watched.listeners.size > 0 || this.#watched.get(threadId) !== watched) return
      this.#watched.delete(threadId)
      this.#send({ t: 'unwatch', threadId })
    }
  }

  #send(message: ClientMessage): void {
    if (this.#open) this.#socket?.send(JSON.stringify(message))
  }

  #connect(): void {
    clearTimeout(this.#retry)
    if (!this.#wanted || this.#socket) return
    const startedAt = Date.now()
    const socket = new WebSocket(this.url)
    this.#socket = socket
    socket.onopen = () => {
      this.#open = true
      const missed = this.#missed || Date.now() - startedAt > GAP_MS
      this.#missed = false
      for (const threadId of this.#watched.keys()) this.#send({ t: 'watch', threadId })
      this.#listen()
      if (missed) this.on.resync()
    }
    socket.onmessage = (e: MessageEvent<unknown>) => {
      this.#listen()
      // Only now: a server that accepts and hangs up at once must not be asked again without a pause.
      this.#failures = 0
      if (typeof e.data === 'string') this.#receive(JSON.parse(e.data) as ServerMessage)
    }
    socket.onclose = ({ code }) => {
      const refused = !this.#open
      this.#drop()
      if (code === WS_SESSION_ENDED) {
        this.#wanted = false
        this.on.ended()
        return
      }
      this.#retryLater()
      if (refused) this.on.refused()
    }
  }

  /** Forgets the connection without waiting for the other side, which may be gone. */
  #drop(): void {
    clearTimeout(this.#retry)
    clearTimeout(this.#heartbeat)
    const socket = this.#socket
    this.#socket = null
    this.#open = false
    // A snapshot from this connection stops being current now.
    for (const entry of this.#watched.values()) entry.thread = null
    if (!socket) return
    socket.onopen = socket.onmessage = socket.onclose = null
    socket.close()
  }
  #retryLater(): void {
    if (!this.#wanted) return
    this.#missed = true
    const delay = Math.min(MAX_DELAY_MS, 1000 * 2 ** this.#failures++)
    // Not everyone at the same moment after a restart.
    this.#retry = setTimeout(() => this.#connect(), delay * (0.5 + Math.random() / 2))
  }

  /** Anything that arrives proves that the connection works. After a silence, ask. */
  #listen(): void {
    clearTimeout(this.#heartbeat)
    this.#heartbeat = setTimeout(() => this.#ping(), PING_MS)
  }
  #ping(): void {
    clearTimeout(this.#heartbeat)
    this.#send({ t: 'ping' })
    this.#heartbeat = setTimeout(() => {
      this.#drop()
      this.#retryLater()
    }, PONG_MS)
  }
  /** The network is back, or the laptop was opened. */
  #wake = (): void => {
    if (!this.#wanted) return
    if (this.#open) this.#ping()
    else if (!this.#socket) this.#connect()
  }

  #receive(message: ServerMessage): void {
    if (message.t === 'change') {
      this.on.change({ topic: message.topic, id: message.id })
      if (message.topic === 'threads' || message.topic === 'projects') for (const [threadId, entry] of this.#watched) if (entry.gone) this.#send({ t: 'watch', threadId })
    }
    else if (message.t === 'thread') this.#update(message.thread.id, () => message.thread)
    else if (message.t === 'live') this.#update(message.threadId, (thread) => thread && withLive(thread, message.message, message.run))
    else if (message.t === 'gone') {
      const entry = this.#watched.get(message.threadId)
      if (!entry || entry.gone) return
      entry.gone = true
      entry.thread = null
      // Whoever shows it asks for it again and learns why.
      this.on.change({ topic: 'threads', id: message.threadId })
    }
  }
  /** Messages about a thread that isn't watched any more were already on their way. */
  #update(threadId: Id, next: (thread: ThreadDetail | null) => ThreadDetail | null): void {
    const entry = this.#watched.get(threadId)
    const thread = entry && next(entry.thread)
    if (!thread) return
    entry.thread = thread
    entry.gone = false
    for (const listener of [...entry.listeners]) listener(thread)
  }
}
