import type { ConfirmationPart, Id, Message, MessagePart, Run, ToolPart } from '@pageflow/shared'
import { newId, nowIso } from '../util'

export const newReply = (run: Pick<Run, 'id' | 'threadId'>): Message => ({ id: newId('msg'), threadId: run.threadId, role: 'assistant', authorId: null, refs: [], parts: [], createdAt: nowIso(), runId: run.id })

/** Calls `fn` at once and then at most every `ms`, the last time after the last call. */
function throttle(ms: number, fn: () => void): { call: () => void; cancel: () => void } {
  let timer: NodeJS.Timeout | undefined
  let again = false
  const run = () => {
    again = false
    timer = setTimeout(() => {
      timer = undefined
      if (again) run()
    }, ms)
    fn()
  }
  return {
    call: () => (timer ? void (again = true) : run()),
    cancel: () => {
      clearTimeout(timer)
      timer = undefined
      again = false
    },
  }
}

/**
 * The message a run is writing, in memory. Watchers get it as it grows. It is stored at every
 * new part and now and then in between, so a crash loses at most the sentence being typed.
 * States are replaced, never changed, so a snapshot that was sent stays as it was.
 */
export class Reply {
  #run: Run
  #message: Message | null = null
  #writing: string | null = null
  #closed = false
  readonly #live: ReturnType<typeof throttle>
  readonly #later: ReturnType<typeof throttle>

  constructor(
    run: Run,
    private readonly o: { liveMs: number; saveMs: number; publish: (run: Run, message: Message | null) => void; save: (run: Run, message: Message | null) => void },
  ) {
    this.#run = run
    this.#live = throttle(o.liveMs, () => o.publish(this.#run, this.#message))
    this.#later = throttle(o.saveMs, () => this.#save())
  }
  get run(): Run {
    return this.#run
  }
  get message(): Message | null {
    return this.#message
  }

  /** The state with another part, without taking it over yet. */
  with(part: MessagePart): Message {
    const message = this.#message ?? newReply(this.#run)
    return { ...message, parts: [...message.parts, part] }
  }
  withConfirmation(id: Id, patch: Pick<ConfirmationPart, 'status' | 'decidedBy'>): Message {
    const message = this.#message ?? newReply(this.#run)
    return { ...message, parts: message.parts.map((p) => (p.type === 'confirmation' && p.id === id ? { ...p, ...patch } : p)) }
  }
  /** Takes over a state the queue has just stored. */
  replace(run: Run, message: Message): void {
    this.#run = run
    this.#message = message
  }

  text(id: string, text: string): void {
    if (this.#closed) return
    const last = this.#message?.parts.at(-1)
    if (this.#message && last?.type === 'text' && this.#writing === id) {
      this.#message = { ...this.#message, parts: [...this.#message.parts.slice(0, -1), { type: 'text', text: last.text + text }] }
      this.#live.call()
      this.#later.call()
      return
    }
    const start = text.trimStart()
    if (!start) return
    this.#writing = id
    this.#add({ type: 'text', text: start })
  }
  startTool(part: Pick<ToolPart, 'label' | 'detail' | 'target'>, id = newId('tool')): Id {
    this.#add({ type: 'tool', id, status: 'running', ...part })
    return id
  }
  endTool(id: Id, patch: Partial<ToolPart> & Pick<ToolPart, 'status'>): void {
    if (this.#closed || !this.#message) return
    this.#message = { ...this.#message, parts: this.#message.parts.map((p) => (p.type === 'tool' && p.id === id ? { ...p, ...patch } : p)) }
    this.#changed()
  }
  hasTool(id: Id): boolean {
    return this.#message?.parts.some((p) => p.type === 'tool' && p.id === id) ?? false
  }
  progress(patch: Partial<Pick<Run, 'progress' | 'usage'>>): void {
    if (this.#closed) return
    this.#run = { ...this.#run, ...patch }
    this.#live.call()
    this.#later.call()
  }
  /** From here on the stored message is the truth. */
  close(): void {
    this.#closed = true
    this.#live.cancel()
    this.#later.cancel()
  }

  #add(part: MessagePart): void {
    if (this.#closed) return
    this.#message = this.with(part)
    this.#changed()
  }
  #changed(): void {
    this.#save()
    this.#live.call()
  }
  #save(): void {
    this.o.save(this.#run, this.#message)
  }
}
