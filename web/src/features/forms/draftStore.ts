import { ApiError, type FormDetail, type FormSchema } from '@pageflow/shared'

export interface DraftState {
  draft: FormSchema
  status: 'saved' | 'waiting' | 'saving' | 'failed' | 'conflict'
  /** Why the last save failed. */
  error: string | null
}
type Save = (input: { rev: number; draft: FormSchema }) => Promise<FormDetail>
type Saved = Pick<FormDetail, 'draft' | 'rev'>

/**
 * The working copy of one form and its autosave. It lives outside React so a
 * save that is still running survives leaving the screen.
 */
export class DraftStore {
  #state: DraftState
  #rev: number
  #latest: Saved
  #save: Save
  #delay: number
  #timer: ReturnType<typeof setTimeout> | undefined
  #running: Promise<boolean> | null = null
  #listeners = new Set<() => void>()

  constructor(form: Saved, save: Save, delay = 700) {
    this.#state = { draft: form.draft, status: 'saved', error: null }
    this.#rev = form.rev
    this.#latest = form
    this.#save = save
    this.#delay = delay
  }

  get = () => this.#state
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }
  get watched() {
    return this.#listeners.size > 0
  }
  #set(patch: Partial<DraftState>) {
    this.#state = { ...this.#state, ...patch }
    this.#listeners.forEach((fn) => fn())
  }

  edit(change: (draft: FormSchema) => FormSchema): void {
    const draft = change(this.#state.draft)
    if (draft === this.#state.draft) return
    const { status } = this.#state
    // A running save picks up newer edits by itself; a conflict waits for a decision.
    if (status === 'saving' || status === 'conflict') return this.#set({ draft })
    this.#set({ draft, status: 'waiting', error: null })
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => void this.flush(), this.#delay)
  }

  /** Saves now. Resolves to whether everything is stored. */
  flush(): Promise<boolean> {
    clearTimeout(this.#timer)
    if (this.#running) return this.#running
    if (this.#state.status === 'saved') return Promise.resolve(true)
    if (this.#state.status === 'conflict') return Promise.resolve(false)
    this.#running = this.#run().finally(() => {
      this.#running = null
    })
    return this.#running
  }

  /** The server can be reached again. */
  async retry(): Promise<boolean> {
    // One that is still running may have started before that.
    await this.#running
    return this.#state.status === 'failed' ? this.flush() : this.#state.status === 'saved'
  }

  async #run(): Promise<boolean> {
    let sent: FormSchema
    do {
      sent = this.#state.draft
      this.#set({ status: 'saving', error: null })
      try {
        this.#rev = (await this.#save({ rev: this.#rev, draft: sent })).rev
      } catch (error) {
        const known = error instanceof ApiError ? error : null
        this.#set({ status: known?.code === 'conflict' ? 'conflict' : 'failed', error: known?.message ?? 'Something went wrong.' })
        return false
      }
    } while (this.#state.draft !== sent)
    this.#set({ status: 'saved' })
    this.#adopt()
    return true
  }

  /** Someone else’s version replaces ours only when ours is stored. */
  receive(form: Saved): void {
    if (form.rev > this.#latest.rev) this.#latest = form
    this.#adopt()
  }
  #adopt() {
    if (this.#state.status !== 'saved' || this.#latest.rev <= this.#rev) return
    this.#rev = this.#latest.rev
    this.#set({ draft: this.#latest.draft })
  }

  /** Ends a conflict with their version. Returns ours, so it can be restored. */
  takeTheirs(form: Saved): FormSchema {
    const mine = this.#state.draft
    this.#rev = form.rev
    this.#set({ draft: form.draft, status: 'saved', error: null })
    return mine
  }
  /** Ends a conflict by saving ours over theirs. */
  keepMine(form: Saved): Promise<boolean> {
    this.#rev = form.rev
    this.#set({ status: 'waiting', error: null })
    return this.flush()
  }
}
