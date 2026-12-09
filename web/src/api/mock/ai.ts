import {
  ApiError,
  type AssetRef,
  type ChangeEvent,
  type ConfirmationPart,
  type Id,
  type Message,
  type MessagePart,
  type RevisionPart,
  type Run,
  type ThreadDetail,
  type ToolPart,
} from '@pageflow/shared'
import { planChat, runConfirmed, type ChatPlan } from './aiChat'
import { planEdit, planFix } from './aiEdit'
import { applySection, composeSections } from './compose'
import type { Db, RunRow } from './db'
import { getDev, pace, sleep } from './dev'
import { ACTIVE, getProject, nowIso, settleStatus, threadDetail, uid, versionFor, writeContent } from './services'
import { emit, onChange, read, write } from './store'

/**
 * Plays the part of the server's run queue. Text streams to watchers in memory;
 * finished parts are stored, so a refresh loses nothing but the sentence being typed.
 */
const MAX_PARALLEL = 3
/** A run whose tab has been silent this long counts as interrupted. */
const STALE_MS = 12_000

type Watcher = (thread: ThreadDetail) => void
const watchers = new Map<Id, Set<Watcher>>()
const live = new Map<Id, ThreadDetail>()
const stopped = new Set<Id>()

export const DEFAULT_MODEL = 'claude-opus'
export const liveThread = (threadId: Id) => live.get(threadId) ?? null

export function watchThread(threadId: Id, listener: Watcher): () => void {
  const set = watchers.get(threadId) ?? new Set()
  watchers.set(threadId, set.add(listener))
  const current = live.get(threadId)
  if (current) listener(current)
  return () => set.delete(listener)
}
const notify = (thread: ThreadDetail) => watchers.get(thread.id)?.forEach((fn) => fn(structuredClone(thread)))

/** Settles anything time has overtaken. Called before every read and write. */
export function sweep(db: Db): void {
  const now = Date.now()
  for (const run of db.runs) {
    if ((run.status === 'running' || run.status === 'queued') && now - run.beatAt > STALE_MS) {
      run.status = 'interrupted'
      run.finishedAt = nowIso()
      run.progress = null
      for (const m of db.messages) if (m.runId === run.id) for (const p of m.parts) if (p.type === 'tool' && p.status === 'running') p.status = 'error'
      const project = db.projects.find((p) => p.buildThreadId === run.threadId && p.status === 'building')
      if (project) {
        project.checks.push({ id: 'interrupted', severity: 'error', message: 'The build was interrupted before it finished.', slot: null })
        settleStatus(project)
      }
    }
  }
  for (const message of db.messages)
    for (const part of message.parts)
      if (part.type === 'confirmation' && part.status === 'pending' && Date.parse(part.expiresAt) < now) {
        part.status = 'expired'
        const run = db.runs.find((r) => r.id === message.runId)
        if (run?.status === 'waiting') Object.assign(run, { status: 'done', finishedAt: nowIso() })
      }
}

/** Throws when the member can't start a run right now. */
export function assertAiAvailable(db: Db, userId: Id, modelId: string): void {
  const user = db.users.find((u) => u.id === userId)
  if (user?.role !== 'owner' && !db.workspace.membersCanUseAi)
    throw new ApiError('ai_unavailable', 'The owner has turned off AI for members.')
  const provider = modelId.startsWith('codex') ? 'codex' : 'claude'
  const name = provider === 'codex' ? 'Codex' : 'Claude'
  const connection = db.connections.find((c) => c.provider === provider)
  if (connection?.status === 'expired') throw new ApiError('ai_unavailable', `The ${name} sign-in has expired. Reconnect it in Settings.`)
  if (connection?.status === 'limited') {
    const time = connection.resetsAt ? new Date(connection.resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'later'
    throw new ApiError('ai_limit', `The ${name} plan limit is reached. It resets at ${time}.`)
  }
  if (connection?.status !== 'connected') throw new ApiError('ai_unavailable', `${name} isn’t connected. The owner can connect it in Settings.`)
}

export function addUserMessage(db: Db, threadId: Id, userId: Id, text: string, refs: AssetRef[]): void {
  db.messages.push({ id: uid('msg'), threadId, role: 'user', authorId: userId, refs, parts: [{ type: 'text', text }], createdAt: nowIso(), runId: null })
  const thread = db.threads.find((t) => t.id === threadId)
  if (thread) thread.updatedAt = nowIso()
}

export function queueRun(db: Db, threadId: Id, userId: Id, modelId: string, kind: Run['kind']): RunRow {
  const existing = db.runs.find((r) => r.threadId === threadId && ACTIVE.has(r.status))
  if (existing) throw new ApiError('conflict', 'Wait for the current reply, or stop it first.')
  const run: RunRow = {
    id: uid('run'),
    threadId,
    kind,
    status: 'queued',
    modelId,
    startedBy: userId,
    startedAt: nowIso(),
    finishedAt: null,
    progress: null,
    error: null,
    beatAt: Date.now(),
  }
  db.runs.push(run)
  return run
}

class Stopped extends Error {}

/** One assistant turn: a message that grows while the run works. */
class Turn {
  private thread!: ThreadDetail
  private message: Message
  private beat: ReturnType<typeof setInterval> | null = null
  private unlisten: (() => void) | null = null

  constructor(private run: Run) {
    this.message = { id: uid('msg'), threadId: run.threadId, role: 'assistant', authorId: null, refs: [], parts: [], createdAt: nowIso(), runId: run.id }
  }

  async open(): Promise<void> {
    this.beat = setInterval(() => void this.heartbeat(), 4000)
    // Stop can be pressed in another tab, which only reaches this one through stored data.
    this.unlisten = onChange((e) => {
      if (e.topic === 'threads' && e.id === this.run.threadId)
        void read((db) => {
          if (db.runs.some((r) => r.id === this.run.id && r.status === 'stopped') && this.unlisten) stopped.add(this.run.id)
        })
    })
    for (;;) {
      const started = await write((db) => {
        const row = db.runs.find((r) => r.id === this.run.id)
        if (!row || !ACTIVE.has(row.status)) throw new Stopped()
        row.beatAt = Date.now()
        // Abandoned runs must not hold a place in the queue.
        sweep(db)
        if (db.runs.filter((r) => r.status === 'running').length >= MAX_PARALLEL) return false
        row.status = 'running'
        this.run = row
        return true
      })
      this.check()
      if (started) break
      await sleep(500)
    }
    await this.save()
  }
  private heartbeat() {
    return write((db) => {
      const row = db.runs.find((r) => r.id === this.run.id)
      if (row) row.beatAt = Date.now()
    })
  }
  check(): void {
    if (stopped.has(this.run.id)) throw new Stopped()
  }
  private push(): void {
    this.thread = {
      ...this.thread,
      messages: [...this.thread.messages.filter((m) => m.id !== this.message.id), ...(this.message.parts.length ? [this.message] : [])],
      activeRun: ACTIVE.has(this.run.status) ? this.run : null,
      lastRun: this.run,
    }
    live.set(this.thread.id, this.thread)
    notify(this.thread)
  }
  /** Stores the message and run, plus any domain change in the same step. */
  async save<T>(change?: (db: Db) => T, ...events: ChangeEvent[]): Promise<T | undefined> {
    let result: T | undefined
    this.thread = await write(
      (db) => {
        const row = db.runs.find((r) => r.id === this.run.id)
        if (row?.status === 'stopped' && this.run.status !== 'stopped') throw new Stopped()
        result = change?.(db)
        if (row) Object.assign(row, this.run, { beatAt: Date.now() })
        const index = db.messages.findIndex((m) => m.id === this.message.id)
        if (index >= 0) db.messages[index] = this.message
        else if (this.message.parts.length) db.messages.push(this.message)
        const thread = db.threads.find((t) => t.id === this.run.threadId)
        if (!thread) throw new Stopped()
        thread.updatedAt = nowIso()
        return threadDetail(db, thread)
      },
      ...events,
      { topic: 'threads', id: this.run.threadId },
    )
    this.push()
    return result
  }
  progress(value: number, label: string, section: string | null = null): void {
    this.run = { ...this.run, progress: { value, label, section } }
    this.push()
  }
  add(part: MessagePart): void {
    this.message = { ...this.message, parts: [...this.message.parts, part] }
  }
  async say(text: string): Promise<void> {
    const before = this.message.parts
    const tokens = text.match(/\S+\s*/g) ?? []
    const step = getDev().latency === 'instant' ? 12 : 2
    for (let i = step; i < tokens.length + step; i += step) {
      this.check()
      this.message = { ...this.message, parts: [...before, { type: 'text', text: tokens.slice(0, i).join('') }] }
      this.push()
      await pace(45)
    }
    await this.save()
  }
  async tool(label: string, detail: string, ms: number, target: AssetRef | null, change?: (db: Db) => string | void, ...events: ChangeEvent[]): Promise<void> {
    this.check()
    const part: ToolPart = { type: 'tool', id: uid('tool'), label, detail, status: 'running', target }
    const before = this.message.parts
    this.add(part)
    this.push()
    await pace(ms)
    this.check()
    const finish = (status: ToolPart['status'], text: string) => {
      this.message = { ...this.message, parts: [...before, { ...part, status, detail: text }] }
    }
    try {
      await this.save((db) => finish('done', change?.(db) ?? detail), ...events)
    } catch (error) {
      if (error instanceof Stopped) throw error
      finish('error', error instanceof ApiError ? error.message : 'Something went wrong.')
      await this.save()
      throw error
    }
  }
  async close(status: Run['status'], error: Run['error'] = null, ...events: ChangeEvent[]): Promise<void> {
    if (this.beat) clearInterval(this.beat)
    this.unlisten?.()
    this.unlisten = null
    this.run = { ...this.run, status, error, progress: null, finishedAt: status === 'waiting' ? null : nowIso() }
    this.message = {
      ...this.message,
      parts: this.message.parts.map((p) => (p.type === 'tool' && p.status === 'running' ? { ...p, status: 'error', detail: 'Stopped' } : p)),
    }
    await this.save(undefined, ...events).catch(() => undefined)
    live.delete(this.run.threadId)
  }
}

/** Runs `work` as one turn and always leaves the run in a finished state. */
function perform(run: Run, work: (turn: Turn) => Promise<Run['status'] | void>, onEnd?: (db: Db) => void, ...events: ChangeEvent[]): void {
  const turn = new Turn(run)
  const finish = async () => {
    if (onEnd) await write(onEnd, ...events)
  }
  void (async () => {
    try {
      await turn.open()
      const status = (await work(turn)) ?? 'done'
      await finish()
      await turn.close(status, null, ...events)
    } catch (error) {
      await finish()
      if (error instanceof Stopped) await turn.close('stopped', null, ...events)
      else await turn.close('failed', { code: error instanceof ApiError ? error.code : 'network', message: error instanceof ApiError ? error.message : 'The reply stopped unexpectedly.' }, ...events)
    } finally {
      stopped.delete(run.id)
    }
  })()
}

// ── Build ─────────────────────────────────────────────────────────────────

export function startBuild(run: Run, projectId: Id): void {
  const changed: ChangeEvent = { topic: 'projects', id: projectId }
  const author = { type: 'ai' as const, runId: run.id, userId: run.startedBy }
  perform(
    run,
    async (turn) => {
      const { project, version, templateName } = await read((db) => {
        const row = getProject(db, projectId)
        const tv = versionFor(db, row)
        if (!tv) throw new ApiError('invalid', 'The template is missing.')
        return { project: row, version: tv, templateName: db.templates.find((t) => t.id === tv.templateId)?.name ?? 'Template' }
      })
      turn.progress(0.04, 'Reading the brief')
      await turn.tool('Read the brief', `${project.brief.answers.length} answers`, 700, null)
      turn.progress(0.1, 'Reading the template')
      await turn.tool('Read the template', `${templateName}, version ${version.number}`, 700, null)

      const drafts = composeSections(version.manifest, project.brief.answers)
      const hidden = drafts.filter((d) => d.hide).map((d) => d.label.toLowerCase())
      await turn.say(
        hidden.length
          ? `I’ll fill the page from the client’s answers. The brief doesn’t cover ${list(hidden)}, so I’ll leave ${hidden.length > 1 ? 'those sections' : 'that section'} out.`
          : 'The brief covers every section, so I’ll work through the page from top to bottom.',
      )
      const written = drafts.filter((d) => !d.hide && Object.keys(d.slots).length > 0)
      // Hidden sections first, so the preview only shows what will stay.
      let first = true
      for (const [i, draft] of written.entries()) {
        turn.progress(0.15 + (0.65 * i) / written.length, `Writing ${draft.label.toLowerCase()}`, draft.key || null)
        await turn.tool(
          `Wrote ${draft.label.toLowerCase()}`,
          `${Object.keys(draft.slots).length} ${Object.keys(draft.slots).length === 1 ? 'field' : 'fields'}`,
          950,
          null,
          (db) => {
            const row = getProject(db, projectId)
            const steps = first ? [...drafts.filter((d) => d.hide), draft] : [draft]
            const content = steps.reduce(applySection, row.content ?? structuredClone(version.sample))
            writeContent(db, row, { content, summary: draft.label, kind: 'build', author, building: true })
          },
          changed,
        )
        first = false
      }
      turn.progress(0.88, 'Checking mobile and desktop')
      const result = { errors: 0, warnings: 0, messages: [] as string[] }
      await turn.tool('Checked the page', 'Mobile and desktop', 1100, null, (db) => {
        const { checks } = getProject(db, projectId)
        result.errors = checks.filter((c) => c.severity === 'error').length
        result.warnings = checks.length - result.errors
        result.messages = checks.map((c) => c.message)
        return checks.length ? `${checks.length} to review` : 'Mobile and desktop'
      })
      turn.progress(0.96, 'Finishing')
      await turn.say(
        result.errors
          ? `The page is built, but ${result.errors === 1 ? 'one place still needs' : `${result.errors} places still need`} real content:\n\n${result.messages.slice(0, 5).map((m) => `- ${m}`).join('\n')}\n\nSend me the details, or edit them under Content.`
          : 'The page is ready. Every line comes from the client’s answers, so check names, prices and links before you publish.',
      )
      const rev = await read((db) => getProject(db, projectId).rev)
      turn.add({ type: 'revision', rev, changed: written.filter((d) => d.key).map((d) => d.label) })
    },
    (db) => {
      const row = db.projects.find((p) => p.id === projectId)
      if (!row) return
      const version = versionFor(db, row)
      if (!row.content && version) row.content = structuredClone(version.sample)
      settleStatus(row)
    },
    changed,
  )
}

export const list = (items: string[]) =>
  items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} or ${items.at(-1) ?? ''}`

export function startRefine(run: Run, projectId: Id, text: string): void {
  const changed: ChangeEvent = { topic: 'projects', id: projectId }
  perform(run, async (turn) => {
    const { row, version } = await read((db) => {
      const project = getProject(db, projectId)
      return { row: project, version: versionFor(db, project) }
    })
    if (!version || !row.content) throw new ApiError('invalid', 'This project hasn’t been built yet.')
    turn.progress(0.2, 'Reading the page')
    await turn.tool('Read the page', `${version.manifest.slots.length} fields`, 500, null)
    const plan = run.kind === 'fix' ? planFix(version.manifest, row.content, row.checks) : planEdit(version.manifest, row.content, text)
    if (!plan.content) {
      await turn.say(plan.reply)
      return
    }
    const content = plan.content
    let rev = 0
    turn.progress(0.6, `Updating ${plan.changed.join(', ').toLowerCase()}`, version.manifest.sections.find((s) => plan.changed.includes(s.label))?.key ?? null)
    await turn.tool(
      `Updated ${plan.changed.join(', ').toLowerCase()}`,
      plan.detail,
      900,
      null,
      (db) => {
        const project = getProject(db, projectId)
        writeContent(db, project, { content, summary: text.length > 80 ? `${text.slice(0, 77)}…` : text, kind: 'request', author: { type: 'ai', runId: run.id, userId: run.startedBy } })
        rev = project.rev
      },
      changed,
    )
    await turn.say(plan.reply)
    const part: RevisionPart = { type: 'revision', rev, changed: plan.changed }
    turn.add(part)
  })
}

// ── General chat ──────────────────────────────────────────────────────────

async function follow(turn: Turn, plan: ChatPlan): Promise<Run['status'] | void> {
  for (const step of plan.steps) {
    if (step.type === 'say') await turn.say(typeof step.text === 'string' ? step.text : step.text())
    else if (step.type === 'tool') await turn.tool(step.label, step.detail, step.ms ?? 700, step.target ?? null, step.change, ...(step.events ?? []))
    else {
      const part: ConfirmationPart = {
        type: 'confirmation',
        id: uid('conf'),
        ...step.confirmation,
        status: 'pending',
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        decidedBy: null,
      }
      turn.add(part)
      return 'waiting'
    }
  }
}

export function startChat(run: Run, text: string, refs: AssetRef[]): void {
  perform(run, async (turn) => {
    await pace(400)
    const plan = await read((db) => planChat(db, { text, refs, earlier: db.messages.filter((m) => m.threadId === run.threadId).flatMap((m) => m.refs).reverse(), userId: run.startedBy }))
    return follow(turn, plan)
  })
}

/** Records the answer. The action itself runs in a fresh turn with permissions checked again. */
export async function decide(confirmationId: Id, approve: boolean, userId: Id): Promise<void> {
  const { run, part } = await write((db) => {
    sweep(db)
    const message = db.messages.find((m) => m.parts.some((p) => p.type === 'confirmation' && p.id === confirmationId))
    const found = message?.parts.find((p): p is ConfirmationPart => p.type === 'confirmation' && p.id === confirmationId)
    const thread = db.threads.find((t) => t.id === message?.threadId)
    if (!message || !found || thread?.ownerId !== userId) throw new ApiError('not_found', 'This request doesn’t exist.')
    if (found.status !== 'pending') throw new ApiError('expired', 'This request was already answered or has expired.')
    found.status = approve ? 'approved' : 'declined'
    found.decidedBy = userId
    const old = db.runs.find((r) => r.id === message.runId)
    if (old) Object.assign(old, { status: 'done', finishedAt: nowIso() })
    return { run: queueRun(db, message.threadId, userId, old?.modelId ?? DEFAULT_MODEL, 'chat'), part: found }
  })
  emit({ topic: 'threads', id: run.threadId })
  perform(run, async (turn) => {
    const plan = approve ? await read((db) => runConfirmed(db, part, userId)) : { steps: [{ type: 'say' as const, text: 'OK, I haven’t changed anything.' }] }
    return follow(turn, plan)
  })
}

export async function stopRun(runId: Id): Promise<void> {
  stopped.add(runId)
  const ended = await write((db) => {
    const run = db.runs.find((r) => r.id === runId)
    // A run owned by a closed tab, or one waiting for an answer, has nobody else to end it.
    if (run && (run.status === 'waiting' || !live.has(run.threadId))) {
      Object.assign(run, { status: 'stopped', finishedAt: nowIso(), progress: null })
      for (const m of db.messages) if (m.runId === runId) for (const p of m.parts) if (p.type === 'confirmation' && p.status === 'pending') p.status = 'declined'
      const thread = db.threads.find((t) => t.id === run.threadId)
      const project = db.projects.find((p) => p.id === thread?.projectId)
      if (project?.status === 'building') settleStatus(project)
      stopped.delete(runId)
      return run
    }
    return null
  })
  if (ended) emit({ topic: 'threads', id: ended.threadId }, { topic: 'projects', id: null })
}
