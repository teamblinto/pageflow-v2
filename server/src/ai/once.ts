import type { Id, Message } from '@pageflow/shared'

/**
 * Secrets that only the member may see, by the step that made them. They are put into messages
 * on their way to somebody who may read the conversation, so they are never stored, logged or
 * given to a model. After a restart or a few minutes they are gone.
 */
export class OnceValues {
  readonly #values = new Map<Id, string>()
  constructor(private readonly ms: number) {}

  keep(partId: Id, value: string): void {
    this.#values.set(partId, value)
    setTimeout(() => this.#values.delete(partId), this.ms).unref()
  }
  show(message: Message): Message {
    if (!message.parts.some((p) => p.type === 'tool' && this.#values.has(p.id))) return message
    return {
      ...message,
      parts: message.parts.map((p) => {
        const once = p.type === 'tool' ? this.#values.get(p.id) : undefined
        return p.type === 'tool' && once !== undefined ? { ...p, once } : p
      }),
    }
  }
}
