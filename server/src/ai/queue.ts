import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { ApiError, type ConfirmationPart, type Id, type Message, type MessagePart, type ProviderId, type Run, type RunUsage, type ThreadDetail } from '@pageflow/shared'
import type { Actor } from '../http/context'
import type { Core } from '../services'
import { isoIn, isPast, MINUTE, newId } from '../util'
import { runsDir } from './cleanup'
import type { AiProvider, ProviderTurn, RunProfiles, RunScope, TurnEvent, TurnInput, TurnOutcome, TurnUsage } from './contract'
import { Deadline } from './deadline'
import { OnceValues } from './once'
import { continuation, transcript } from './prompt'
import { billingError, expiredError, limitError, modelLimitError, SAVED, turnedOff, type Providers } from './providers'
import { newReply, Reply } from './reply'
import { hideSecrets } from './secrets'
import type { AiStore, EndStatus, NewRun, ThreadRow } from './store'
import { bindTools, type Answer, type Card, type ToolHost } from './tools'

export interface RunLimits {
  /** Working time of a run. */
  wallMs: number
  /** Longest silence. */
  idleMs: number
  /** Model round trips per turn. */
  maxTurns: number
  confirmMs: number
  /** How long a member can see a secret that a tool made for them. */
  onceMs: number
  /** Between asking a process to stop and ending it. */
  graceMs: number
  liveMs: number
  saveMs: number
}
export const LIMITS: RunLimits = { wallMs: 30 * MINUTE, idleMs: 10 * MINUTE, maxTurns: 60, confirmMs: 5 * MINUTE, onceMs: 10 * MINUTE, graceMs: 5000, liveMs: 50, saveMs: 1000 }

const OUTCOME = { done: 'finished', stopped: 'stopped', interrupted: 'interrupted', failed: 'failed' } as const
/** Trying again continues the reply, so it says so. */
const failure = (what: string) => new ApiError('network', `${what} ${SAVED} Try again to go on from there.`)
const unexpected = () => failure('The reply stopped unexpectedly.')
const silent = () => failure('The AI stopped responding.')
const shown = ({ code, message }: ApiError): Run['error'] => ({ code, message })

/** What a program says about its failure is logged and kept in the run's events. */
const withoutSecrets = (outcome: TurnOutcome): TurnOutcome => (outcome.status === 'failed' ? { ...outcome, error: { ...outcome.error, message: hideSecrets(outcome.error.message) } } : outcome)

/** Everything the turns of a run used. How full the conversation is doesn't add up: the last one knows. */
function addUsage(a: TurnUsage, b: TurnUsage, contextMax: number | null): TurnUsage {
  const sum = { ...a }
  for (const key of ['inputTokens', 'cachedTokens', 'outputTokens', 'turns'] as const) if (b[key] !== undefined) sum[key] = (a[key] ?? 0) + b[key]
  if (b.context) sum.context = { used: b.context.used, max: b.context.max ?? a.context?.max ?? contextMax }
  return sum
}
const shownUsage = ({ inputTokens = 0, cachedTokens, outputTokens = 0, context = null }: TurnUsage): RunUsage => ({ inputTokens, cachedTokens: cachedTokens ?? null, outputTokens, context })

/** The run was settled while its code was still busy. Nothing is left to do. */
class Ended extends Error {}
/** The member who started the run was removed or may no longer use AI. */
class NotAllowed extends Error {
  constructor(readonly reason: ApiError) {
    super(reason.message)
  }
}

/** The reply came to a limit of ours. Nothing is wrong, so it can simply be continued. */
class Unfinished extends Error {
  constructor(readonly reason: ApiError) {
    super(reason.message)
  }
}

/** A started run in memory. It exists until its process is gone, which can be after the run has ended. */
interface Job {
  thread: ThreadRow
  reply: Reply
  abort: AbortController
  deadline: Deadline
  /** Empty until the work starts. */
  provider: ProviderId
  turn: ProviderTurn | null
  killer: NodeJS.Timeout | undefined
  question: { resolve: (answer: Answer) => void; timer: NodeJS.Timeout } | null
  sessionId: string | null
  /** Of the turns that have ended. */
  usage: TurnUsage
  /** Of the turn that is running. */
  turnUsage: TurnUsage | undefined
  contextMax: number | null
  ended: boolean
  finished: Promise<void>
}

/**
 * Runs, in the order they were asked for. The database says what exists and what state it is
 * in; memory holds only the processes and the sentence being written. A run ends in one
 * transaction, whatever ended it, and its process is cleaned up after that.
 *
 * `maxRuns` counts runs that work. A run that waits for a member's answer lets the next one
 * go ahead, or a few forgotten questions would block everybody for five minutes. It goes on
 * at once when the answer comes, so for a moment more runs can work. Its process stays
 * alive, so processes have a limit of their own: twice as many. With `maxRuns` 1 the server
 * has room for one process, and a waiting run keeps its place.
 */
export class RunQueue {
  readonly #jobs = new Map<Id, Job>()
  readonly #once: OnceValues
  readonly #maxProcesses: number
  #open = false
  #closing = false

  constructor(
    private readonly s: Core,
    private readonly o: { store: AiStore; providers: Providers; profiles: RunProfiles; limits: RunLimits },
  ) {
    this.#once = new OnceValues(o.limits.onceMs)
    const { maxRuns } = s.config.ai
    this.#maxProcesses = maxRuns === 1 ? 1 : maxRuns * 2
    // Turning AI off for members takes effect at once, not at the next tool call.
    s.bus.on((e) => {
      if (e.kind === 'change' && e.topic === 'workspace') this.#guard('runs couldn’t be stopped', () => this.#stopNotAllowed())
    })
  }

  // ── For the services ────────────────────────────────────────────────────

  /** Call it in the transaction that stores the message. */
  add(input: NewRun): Run {
    const run = this.o.store.addRun(input)
    this.#announce(run.threadId)
    this.s.db.afterCommit(() => this.open())
    return run
  }
  /** What is stored, with the message being written as it is right now. Only for people who may see the thread: it can hold secrets that are shown once. */
  detail(thread: ThreadRow): ThreadDetail {
    const detail = this.#current(thread)
    return { ...detail, messages: detail.messages.map((m) => this.#once.show(m)) }
  }
  #current(thread: ThreadRow): ThreadDetail {
    const detail = this.o.store.detail(thread)
    const job = detail.activeRun && this.#jobs.get(detail.activeRun.id)
    if (!job || job.ended) return detail
    const { run, message } = job.reply
    return { ...detail, activeRun: run, lastRun: run, messages: message ? [...detail.messages.filter((m) => m.id !== message.id), message] : detail.messages }
  }
  stop(runId: Id, error: ApiError | null = null): void {
    this.#settle(runId, 'stopped', error)
  }
  stopProvider(id: ProviderId, error: ApiError): void {
    for (const run of this.o.store.activeRuns()) if (run.provider === id) this.stop(run.id, error)
  }
  /** Resolves when no process works in this thread's folder any more. */
  async released(threadId: Id): Promise<void> {
    await Promise.all([...this.#jobs.values()].filter((j) => j.thread.id === threadId).map((j) => j.finished))
  }
  /** A member's answer. The first one counts. */
  answer(confirmationId: Id, approve: boolean, by: Id): void {
    const row = this.o.store.confirmation(confirmationId)
    if (row?.status === 'pending' && isPast(row.expires_at)) this.#close(confirmationId, 'expired', null)
    if (!this.#close(confirmationId, approve ? 'approved' : 'declined', by)) throw new ApiError('expired', 'This request was already answered or has expired.')
  }

  // ── When the server starts and stops ────────────────────────────────────

  /**
   * Settles what the last process left behind. Runs that never started go on by themselves,
   * but only after a clean stop: after a crash one of them may have been the reason. A project
   * that still waits for a build that has ended is told so.
   */
  recover(): void {
    for (const run of this.o.store.activeRuns()) if (run.status !== 'queued' || run.attempts > 0 || !this.s.cleanStart) this.#settle(run.id, 'interrupted', null)
    for (const run of this.o.store.unsettledBuilds())
      this.s.db.tx(() => {
        this.#outcome(run, this.o.store.anyThread(run.threadId), 'interrupted')
        this.#announce(run.threadId)
      })
  }
  open(): void {
    this.#open = true
    this.#pump()
  }
  /** Ends what is running so that a member can continue it. Queued runs stay queued. */
  async close(): Promise<void> {
    this.#closing = true
    const jobs = [...this.#jobs]
    for (const [id, job] of jobs) {
      this.#settle(id, 'interrupted', null)
      this.#release(job)
    }
    await Promise.all(jobs.map(([, job]) => job.finished))
  }

  // ── Scheduling ──────────────────────────────────────────────────────────

  #pump(): void {
    if (!this.#open || this.#closing) return
    for (const run of this.o.store.queuedRuns()) {
      const jobs = [...this.#jobs.values()]
      if (jobs.length >= this.#maxProcesses) return
      const working = jobs.filter((j) => !j.ended && (j.question === null || this.#maxProcesses === 1)).length
      if (working >= this.s.config.ai.maxRuns) return
      // The process of a stopped run may still be closing its session.
      if (!jobs.some((j) => j.thread.id === run.threadId)) this.#start(run.id)
    }
  }

  #start(runId: Id): void {
    const { store, limits } = this.o
    const { db, bus } = this.s
    const run = db.tx(() => {
      store.startRun(runId)
      store.event(runId, 'start', {})
      return store.run(runId)!
    })
    const thread = store.anyThread(run.threadId)
    const job: Job = {
      thread,
      reply: new Reply(run, {
        liveMs: limits.liveMs,
        saveMs: limits.saveMs,
        publish: (now, message) => bus.thread(thread.id, { t: 'live', threadId: thread.id, message: message && this.#once.show(message), run: now }),
        save: (now, message) => this.#save(now, message),
      }),
      abort: new AbortController(),
      deadline: new Deadline(limits, (why) =>
        this.#guard('a late run couldn’t be ended', () => {
          store.event(runId, 'timeout', { why })
          this.#settle(runId, 'failed', why === 'wall' ? failure('The reply took too long, so it was stopped.') : silent())
        }),
      ),
      provider: '',
      turn: null,
      killer: undefined,
      question: null,
      sessionId: null,
      usage: {},
      turnUsage: undefined,
      contextMax: store.contextMax(run.modelId),
      ended: false,
      finished: Promise.resolve(),
    }
    this.#jobs.set(runId, job)
    this.#announce(thread.id)
    job.deadline.run()
    job.finished = this.#work(job)
      .then(() => this.#settle(runId, 'done', null))
      .catch((err: unknown) => this.#failed(job, err))
      .catch((err: unknown) => this.s.log.error('a run couldn’t be ended', { runId, err }))
      .then(() => {
        this.#release(job)
        this.#jobs.delete(runId)
        this.#guard('the next run couldn’t start', () => this.#pump())
      })
  }

  #failed(job: Job, err: unknown): void {
    if (err instanceof Ended || job.ended) return
    const { run } = job.reply
    if (err instanceof NotAllowed) return this.stop(run.id, err.reason)
    if (err instanceof Unfinished) return this.#settle(run.id, 'interrupted', err.reason)
    if (!(err instanceof ApiError)) this.s.log.error('a run failed', { runId: run.id, err })
    this.#settle(run.id, 'failed', err instanceof ApiError ? err : unexpected())
  }

  // ── One run ─────────────────────────────────────────────────────────────

  async #work(job: Job): Promise<void> {
    const { store, providers, profiles, limits } = this.o
    const { reply, thread } = job
    const { run } = reply
    const profile = profiles[thread.kind]
    // The plan may have run out while the run was in the queue.
    const { provider, modelId: model, effort, fast } = providers.choose(this.#actor(run), run)
    job.provider = provider.id
    const { message, continued } = store.request(run)
    const request = message?.parts.map((p) => (p.type === 'text' ? p.text : '')).join('') ?? ''
    const scope = this.#scope(job)
    const cwd = join(runsDir(this.s.config.homeDir), thread.id)
    mkdirSync(cwd, { recursive: true })

    const start = async (resume: string | null) => {
      const history = resume ? null : transcript(store.messages(thread.id).filter((m) => m.id !== message?.id))
      const setup = await this.#unlessEnded(job, () => profile.setup(scope, { text: continued ? continuation(request) : request, refs: message?.refs ?? [], history }))
      const turn = { system: setup.system, tools: bindTools(setup.tools, this.#host(job)), webSearch: setup.webSearch, model, effort, fast, maxTurns: limits.maxTurns, cwd }
      return { turn, outcome: await this.#turn(job, provider, { ...turn, prompt: setup.prompt, resumeSessionId: resume }) }
    }
    // Another provider can't read this one's session. It gets the conversation as text.
    const session = thread.provider === provider.id ? thread.provider_session_id : null
    let { turn, outcome } = await start(session)
    if (session && outcome.status === 'failed' && outcome.error.code === 'resume_failed') ({ turn, outcome } = await start(null))
    this.#check(job, provider, outcome)

    const todo = await this.#unlessEnded(job, () => profile.review?.(scope) ?? null)
    if (todo) {
      store.event(run.id, 'review', { todo: todo.slice(0, 1000) })
      this.#check(job, provider, await this.#turn(job, provider, { ...turn, prompt: todo, resumeSessionId: job.sessionId }))
    }
    if (!reply.message) throw new ApiError('network', 'The reply came back empty. Try again.')
  }

  async #turn(job: Job, provider: AiProvider, input: Omit<TurnInput, 'onEvent'>): Promise<TurnOutcome> {
    // Stopped while the profile was finishing: no process to interrupt yet, so none may start.
    if (job.ended) throw new Ended()
    const runId = job.reply.run.id
    job.sessionId = input.resumeSessionId
    job.turnUsage = undefined
    job.turn = provider.startTurn({ ...input, onEvent: (e) => this.#event(job, provider, e) })
    const outcome = withoutSecrets(await job.turn.done)
    job.turn = null
    clearTimeout(job.killer)
    // A process that was ended can't say it again.
    const usage = outcome.usage ?? job.turnUsage
    if (usage) {
      job.usage = addUsage(job.usage, usage, job.contextMax)
      job.reply.progress({ usage: shownUsage(job.usage) })
    }
    this.s.db.tx(() => {
      this.o.store.saveUsage(runId, job.usage)
      // It was stopped, and watchers have already seen its end.
      if (job.ended && usage && this.o.store.exists(job.thread.id)) this.#announce(job.thread.id)
      this.o.store.event(runId, 'turn', { status: outcome.status, usage: usage ?? null, ...(outcome.status === 'failed' ? { code: outcome.error.code, message: outcome.error.message.slice(0, 1000) } : {}) })
    })
    if (job.ended) throw new Ended()
    return outcome
  }

  /** Turns what a provider reports into something a member can act on. The details are in the run's events. */
  #check(job: Job, provider: AiProvider, outcome: TurnOutcome): void {
    if (outcome.status === 'done') return
    if (outcome.status === 'interrupted') throw unexpected()
    const { name, id } = provider
    const { code, message } = outcome.error
    this.s.log.warn('an AI turn failed', { runId: job.reply.run.id, provider: id, code, message })
    switch (code) {
      case 'limit':
        this.s.bus.change('ai')
        throw limitError(name, 'during')
      case 'model_limit':
        throw modelLimitError(name)
      case 'signed_out':
      case 'wrong_billing':
        this.s.bus.change('ai')
        void provider.refresh().catch((err: unknown) => this.s.log.warn('the AI connection couldn’t be checked', { provider: id, err }))
        throw code === 'signed_out' ? expiredError(name, 'during') : billingError(name)
      case 'timeout':
        throw silent()
      case 'max_turns':
        throw new Unfinished(new ApiError('network', `This needs more steps than one reply can have. ${SAVED} Continue to let it go on.`))
      case 'provider':
        throw failure(`${name} couldn’t finish this reply.`)
      default:
        throw unexpected()
    }
  }

  #event(job: Job, provider: AiProvider, e: TurnEvent): void {
    if (job.ended) return
    job.deadline.beat()
    if (e.type === 'session') {
      job.sessionId = e.sessionId
      this.o.store.setSession(job.thread.id, provider.id, e.sessionId)
    } else if (e.type === 'text') {
      // Without text it only says that the model is still busy.
      if (e.text) job.reply.text(e.messageId, e.text)
    } else if (e.type === 'usage') {
      job.turnUsage = e.usage
      job.reply.progress({ usage: shownUsage(addUsage(job.usage, e.usage, job.contextMax)) })
    } else {
      const id = `act_${e.id}`
      if (!job.reply.hasTool(id)) job.reply.startTool({ label: e.label, detail: e.detail, target: null }, id)
      if (!e.done) return
      job.reply.endTool(id, { status: 'done', label: e.label, detail: e.detail })
      this.o.store.event(job.reply.run.id, 'activity', { label: e.label, detail: e.detail.slice(0, 300) })
    }
  }

  /** Waits for a profile, but not after the run has ended. */
  async #unlessEnded<T>(job: Job, work: () => T | Promise<T>): Promise<T> {
    const { signal } = job.abort
    const { promise, reject } = Promise.withResolvers<never>()
    const stop = () => reject(new Ended())
    if (signal.aborted) throw new Ended()
    signal.addEventListener('abort', stop, { once: true })
    try {
      return await Promise.race([work(), promise])
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }

  // ── What tools may use ──────────────────────────────────────────────────

  #actor(run: Run): Actor {
    const user = this.s.users.find(run.startedBy)
    if (!user) throw new NotAllowed(new ApiError('ai_unavailable', 'The person who started this is no longer a member.'))
    if (!this.o.providers.allowed(user)) throw new NotAllowed(turnedOff())
    return { userId: user.id, role: user.role, name: user.name }
  }

  #scope(job: Job, approvedBy?: Id): RunScope {
    const { thread, reply, deadline } = job
    const { run } = reply
    // Approving must not let a member do with the owner's run what only the owner may do.
    const limited = approvedBy !== undefined && approvedBy !== run.startedBy && this.s.users.find(approvedBy)?.role !== 'owner'
    const actor = (): Actor => ({ ...this.#actor(run), ...(limited ? { role: 'member' } : {}), signal: job.abort.signal })
    return {
      run: { id: run.id, kind: run.kind, threadId: run.threadId },
      thread: { id: thread.id, kind: thread.kind, projectId: thread.project_id, title: thread.title },
      get actor() {
        return actor()
      },
      signal: job.abort.signal,
      provider: job.provider,
      created: (ref) => this.o.store.addRef(thread.id, ref, 'created'),
      progress: (p) => {
        deadline.beat()
        reply.progress({ progress: p })
      },
    }
  }

  #host(job: Job): ToolHost {
    const { thread, reply, deadline } = job
    const { run } = reply
    return {
      scope: (approvedBy) => {
        try {
          this.#actor(run)
        } catch (err) {
          this.#failed(job, err)
          throw err
        }
        return this.#scope(job, approvedBy)
      },
      mayChange: (ref) => (ref.kind === 'project' && ref.id === thread.project_id) || this.o.store.hasRef(thread.id, ref),
      ask: (tool, args, card) => this.#ask(job, tool, args, card),
      startTool: (part) => {
        deadline.beat()
        return reply.startTool(part)
      },
      endTool: (id, patch, once) => {
        deadline.beat()
        if (once !== undefined) this.#once.keep(id, once)
        reply.endTool(id, patch)
      },
      event: (type, data) => this.o.store.event(run.id, type, data),
      signal: job.abort.signal,
      log: this.s.log,
    }
  }

  // ── Confirmations ───────────────────────────────────────────────────────

  #ask(job: Job, tool: string, args: unknown, card: Card): Promise<Answer> {
    const { store, limits } = this.o
    const id = newId('conf')
    const expiresAt = isoIn(limits.confirmMs)
    const part: ConfirmationPart = { type: 'confirmation', id, ...card, status: 'pending', expiresAt, decidedBy: null }
    return new Promise((resolve) => {
      this.s.db.tx(() => {
        store.addConfirmation({ id, runId: job.reply.run.id, tool, args, expiresAt })
        store.event(job.reply.run.id, 'ask', { tool, title: card.title })
        this.#update(job, 'waiting', job.reply.with(part), () => {
          job.deadline.pause()
          job.question = { resolve, timer: setTimeout(() => this.#guard('a question couldn’t expire', () => this.#close(id, 'expired', null)), limits.confirmMs) }
        })
      })
      this.#pump()
    })
  }

  /** False when it was closed before. */
  #close(id: Id, status: 'approved' | 'declined' | 'expired', by: Id | null): boolean {
    const { store } = this.o
    return this.s.db.tx(() => {
      const row = store.confirmation(id)
      const job = row && this.#jobs.get(row.run_id)
      if (!row || !job || !store.closeConfirmation(id, status, by)) return false
      const target = job.reply.message?.parts.find((p): p is ConfirmationPart => p.type === 'confirmation' && p.id === id)?.target
      if (by) this.s.audit.record(by, `ai.${status}`, target ? { kind: target.kind, id: target.id } : null, { tool: row.tool, runId: row.run_id })
      store.event(row.run_id, 'answer', { tool: row.tool, status })
      this.#update(job, 'running', job.reply.withConfirmation(id, { status, decidedBy: by }), () => {
        const { question } = job
        clearTimeout(question?.timer)
        job.question = null
        job.deadline.run()
        question?.resolve(status === 'approved' && by ? { status, by, args: JSON.parse(row.args) as unknown } : { status: status === 'declined' ? status : 'expired' })
      })
      return true
    })
  }

  /** Stores a new state of a working run, and takes it over in memory once it is safe. */
  #update(job: Job, status: 'running' | 'waiting', message: Message, then: () => void): void {
    const run = { ...job.reply.run, status }
    this.o.store.saveProgress(run)
    this.o.store.saveMessage(message, run.id)
    this.s.db.afterCommit(() => {
      job.reply.replace(run, message)
      then()
    })
    this.#announce(run.threadId)
  }

  // ── Ending ──────────────────────────────────────────────────────────────

  /** The one way a run ends. May be called inside another module's transaction, so memory changes only after the commit. */
  #settle(runId: Id, status: EndStatus, error: ApiError | null): void {
    const { store } = this.o
    const { db } = this.s
    db.tx(() => {
      const run = store.run(runId)
      if (!run || !store.endRun(runId, status, error && shown(error))) return
      const job = this.#jobs.get(runId)
      const thread = store.anyThread(run.threadId)
      const unanswered = status === 'stopped' ? 'declined' : 'expired'
      store.closeConfirmations(runId, unanswered)
      const reply = job?.reply.message ?? store.reply(runId) ?? newReply(run)
      const parts = reply.parts.map((p): MessagePart => {
        if (p.type === 'tool' && p.status === 'running') return { ...p, status: 'error', detail: 'Stopped' }
        return p.type === 'confirmation' && p.status === 'pending' ? { ...p, status: unanswered } : p
      })
      parts.push(...this.#outcome(run, thread, status))
      if (parts.length) store.saveMessage({ ...reply, parts }, runId)
      store.touch(thread.id)
      store.event(runId, 'end', { status, error: error && shown(error) })
      db.afterCommit(() => job && this.#release(job))
      this.#announce(thread.id)
      db.afterCommit(() => this.#pump())
    })
  }

  /** What the profile makes of the result. Its failure must not keep the run from ending. */
  #outcome(run: Run, t: ThreadRow, status: EndStatus): MessagePart[] {
    const { raw } = this.s.db
    const profile = this.o.profiles[t.kind]
    const scope = { run: { id: run.id, kind: run.kind, threadId: run.threadId }, thread: { id: t.id, kind: t.kind, projectId: t.project_id, title: t.title } }
    raw.exec('SAVEPOINT settled')
    try {
      const parts = profile.settled?.(scope, OUTCOME[status]) ?? []
      raw.exec('RELEASE settled')
      return parts
    } catch (err) {
      raw.exec('ROLLBACK TO settled; RELEASE settled')
      this.s.log.error('the result of a run couldn’t be processed', { runId: run.id, err })
      this.#guard('a run left something unfinished', () => profile.unsettled?.(scope))
      return []
    }
  }

  /** Lets go of everything a run holds. Its process gets a moment to stop by itself. */
  #release(job: Job): void {
    if (job.ended) return
    job.ended = true
    job.deadline.pause()
    job.reply.close()
    job.abort.abort()
    clearTimeout(job.question?.timer)
    job.question?.resolve({ status: 'ended' })
    job.question = null
    const { turn } = job
    if (!turn) return
    job.killer = setTimeout(() => turn.kill(), this.o.limits.graceMs)
    void turn.interrupt().catch(() => turn.kill())
  }

  #stopNotAllowed(): void {
    for (const run of this.o.store.activeRuns()) {
      try {
        this.#actor(run)
      } catch (err) {
        if (!(err instanceof NotAllowed)) throw err
        this.stop(run.id, err.reason)
      }
    }
  }

  #save(run: Run, message: Message | null): void {
    // The next save has everything again.
    this.#guard('a reply couldn’t be saved', () =>
      this.s.db.tx(() => {
        this.o.store.saveProgress(run)
        if (message) this.o.store.saveMessage(message, run.id)
      }),
    )
  }
  /** For work started by a timer or an event, where an error has nobody to go to. */
  #guard(message: string, fn: () => void): void {
    try {
      fn()
    } catch (err) {
      this.s.log.error(message, { err })
    }
  }

  #announce(threadId: Id): void {
    const { bus, db } = this.s
    const thread = this.o.store.anyThread(threadId)
    bus.change('threads', threadId, thread.kind === 'chat' ? thread.owner_id : null)
    if (thread.project_id) bus.change('projects', thread.project_id)
    db.afterCommit(() => {
      const now = this.o.store.thread(threadId)
      bus.thread(threadId, now ? { t: 'thread', thread: this.detail(now) } : { t: 'gone', threadId })
    })
  }
}
