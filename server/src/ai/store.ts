import { ApiError, type AssetRef, type ConfirmationPart, type Id, type IsoDate, type Message, type MessagePart, type ProviderId, type Run, type RunUsage, type ThreadDetail, type ThreadSummary, type ThreadUsage } from '@pageflow/shared'
import type { Db } from '../db'
import { DAY, newId, nowIso } from '../util'
import type { TurnUsage } from './contract'

export interface ThreadRow {
  id: Id
  kind: 'build' | 'chat'
  project_id: Id | null
  owner_id: Id
  title: string
  provider: ProviderId | null
  provider_session_id: string | null
  created_at: IsoDate
  updated_at: IsoDate
}
interface RunRow {
  id: Id
  thread_id: Id
  kind: Run['kind']
  status: Run['status']
  model_id: string
  /** Null only in rows that tests made. */
  provider: ProviderId | null
  effort: string | null
  fast: number
  usage: string | null
  started_by: Id
  started_at: IsoDate
  finished_at: IsoDate | null
  attempts: number
  progress: string | null
  error: string | null
}
interface MessageRow {
  id: Id
  thread_id: Id
  run_id: Id | null
  role: Message['role']
  author_id: Id | null
  refs: string
  parts: string
  created_at: IsoDate
}
export interface ConfirmationRow {
  id: Id
  run_id: Id
  thread_id: Id
  tool: string
  args: string
  status: ConfirmationPart['status']
  expires_at: IsoDate
}
/** With what was chosen for it. */
export type NewRun = Pick<Run, 'threadId' | 'kind' | 'modelId' | 'startedBy' | 'effort' | 'fast'> & { provider: { id: ProviderId } }
export type EndStatus = 'done' | 'stopped' | 'interrupted' | 'failed'

/** A project's thread is called what the project is called now. */
const THREAD = 'SELECT t.*, coalesce(p.name, t.title) AS title FROM threads t LEFT JOIN projects p ON p.id = t.project_id'
const ACTIVE = "('queued', 'running', 'waiting')"
const EVENTS_KEPT_MS = 14 * DAY
const EVENTS_PER_RUN = 1000
const DELETED_RUNS = 'ai.deletedRuns'
type DeletedRuns = Record<Id, { runs: number; lastRunAt: IsoDate }>

/** Null when the provider reported nothing. Rows from before an update lack the newer numbers. */
function toUsage(stored: string | null): RunUsage | null {
  const { inputTokens = 0, cachedTokens = null, outputTokens = 0, context = null } = JSON.parse(stored ?? '{}') as TurnUsage
  return inputTokens + outputTokens > 0 || context ? { inputTokens, cachedTokens, outputTokens, context } : null
}
const toRun = (r: RunRow): Run => ({
  id: r.id,
  threadId: r.thread_id,
  kind: r.kind,
  status: r.status,
  modelId: r.model_id,
  startedBy: r.started_by,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  progress: r.progress === null ? null : (JSON.parse(r.progress) as Run['progress']),
  error: r.error === null ? null : (JSON.parse(r.error) as Run['error']),
  effort: r.effort,
  fast: r.fast === 1,
  usage: toUsage(r.usage),
})
const toMessage = (r: MessageRow): Message => ({
  id: r.id,
  threadId: r.thread_id,
  role: r.role,
  authorId: r.author_id,
  refs: JSON.parse(r.refs) as AssetRef[],
  parts: JSON.parse(r.parts) as MessagePart[],
  createdAt: r.created_at,
  // Only a reply belongs to a run. For a request the column says which run answers it.
  runId: r.role === 'user' ? null : r.run_id,
})

/** What each kind of asset is called, and whether it still exists. */
const LABELS: Record<AssetRef['kind'], string> = {
  project: 'SELECT name AS label FROM projects WHERE id = ? AND deleted_at IS NULL',
  form: "SELECT json_extract(draft, '$.title') AS label FROM forms WHERE id = ? AND deleted_at IS NULL",
  template: 'SELECT name AS label FROM templates WHERE id = ? AND deleted_at IS NULL',
  submission: 'SELECT s.label FROM submissions s JOIN forms f ON f.id = s.form_id WHERE s.id = ? AND f.deleted_at IS NULL',
}

/** Adds runs that are about to be deleted to what the owner's usage table counts. */
function keepCounts(db: Db, where: string, id: Id): void {
  const gone = db.all<{ user: Id; runs: number; last: IsoDate }>(`SELECT started_by AS user, count(*) AS runs, max(started_at) AS last FROM runs WHERE ${where} GROUP BY started_by`, id)
  if (gone.length === 0) return
  const kept = db.setting<DeletedRuns>(DELETED_RUNS) ?? {}
  for (const r of gone) {
    const old = kept[r.user]
    kept[r.user] = { runs: r.runs + (old?.runs ?? 0), lastRunAt: old && old.lastRunAt > r.last ? old.lastRunAt : r.last }
  }
  db.setSetting(DELETED_RUNS, kept)
}
/** Call it once, in the transaction that deletes a project for good and before its threads are gone. */
export function keepRunCounts(db: Db, projectId: Id): void {
  keepCounts(db, 'thread_id IN (SELECT id FROM threads WHERE project_id = ?)', projectId)
}

/** Rows of threads, runs, messages and confirmations. Rules live in the queue and the threads service. */
export class AiStore {
  constructor(private readonly db: Db) {}

  // ── Threads ───────────────────────────────────────────────────────────────

  /** A project's thread goes away with the project and comes back when it is restored. */
  thread(id: Id): ThreadRow | undefined {
    return this.db.one<ThreadRow>(`${THREAD} WHERE t.id = ? AND (t.project_id IS NULL OR p.deleted_at IS NULL)`, id)
  }
  /** Also for a deleted project, whose runs still have to end. */
  anyThread(id: Id): ThreadRow {
    const row = this.db.one<ThreadRow>(`${THREAD} WHERE t.id = ?`, id)
    if (!row) throw new ApiError('not_found', 'This chat doesn’t exist.')
    return row
  }
  exists(id: Id): boolean {
    return this.db.one('SELECT 1 FROM threads WHERE id = ?', id) !== undefined
  }
  /** What a provider may still need to continue a conversation. */
  kept(provider: ProviderId): { threadIds: Id[]; sessionIds: string[] } {
    return {
      threadIds: this.db.all<{ id: Id }>('SELECT id FROM threads').map((t) => t.id),
      sessionIds: this.db.all<{ id: string }>('SELECT provider_session_id AS id FROM threads WHERE provider = ? AND provider_session_id IS NOT NULL', provider).map((t) => t.id),
    }
  }
  buildThread(projectId: Id): ThreadRow | undefined {
    return this.db.one<ThreadRow>(`${THREAD} WHERE t.project_id = ?`, projectId)
  }
  chats(ownerId: Id): ThreadSummary[] {
    return this.db.all<ThreadRow>("SELECT * FROM threads WHERE kind = 'chat' AND owner_id = ? ORDER BY updated_at DESC, rowid DESC", ownerId).map((t) => this.summary(t))
  }
  summary(t: ThreadRow): ThreadSummary {
    return { id: t.id, kind: t.kind, title: t.title, updatedAt: t.updated_at, activeRun: this.activeRun(t.id) }
  }
  detail(t: ThreadRow): ThreadDetail {
    return { ...this.summary(t), projectId: t.project_id, messages: this.messages(t.id), lastRun: this.lastRun(t.id), usage: this.threadUsage(t.id) }
  }
  createThread(input: { kind: ThreadRow['kind']; projectId: Id | null; ownerId: Id; title: string }): Id {
    const id = newId('th')
    this.db.insert('threads', { id, kind: input.kind, project_id: input.projectId, owner_id: input.ownerId, title: input.title, created_at: nowIso(), updated_at: nowIso() })
    return id
  }
  rename(id: Id, title: string): void {
    this.db.run('UPDATE threads SET title = ? WHERE id = ?', title, id)
  }
  touch(id: Id): void {
    this.db.run('UPDATE threads SET updated_at = ? WHERE id = ?', nowIso(), id)
  }
  setSession(id: Id, provider: ProviderId, sessionId: string | null): void {
    this.db.run('UPDATE threads SET provider = ?, provider_session_id = ? WHERE id = ?', provider, sessionId, id)
  }
  /** Messages, runs and everything else go with it. The owner's usage table keeps counting the runs. */
  deleteThread(id: Id): void {
    keepCounts(this.db, 'thread_id = ?', id)
    this.db.run('DELETE FROM threads WHERE id = ?', id)
  }

  // ── What a thread may change ──────────────────────────────────────────────

  /** The reference with its current name, or null when the asset is gone. */
  currentRef(kind: AssetRef['kind'], id: Id): AssetRef | null {
    const row = this.db.one<{ label: string }>(LABELS[kind], id)
    return row ? { kind, id, label: row.label } : null
  }
  addRef(threadId: Id, ref: Pick<AssetRef, 'kind' | 'id'>, relation: 'mentioned' | 'created'): void {
    this.db.run('INSERT INTO thread_refs (thread_id, kind, asset_id, relation, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', threadId, ref.kind, ref.id, relation, nowIso())
  }
  hasRef(threadId: Id, ref: Pick<AssetRef, 'kind' | 'id'>): boolean {
    return this.db.one('SELECT 1 FROM thread_refs WHERE thread_id = ? AND kind = ? AND asset_id = ?', threadId, ref.kind, ref.id) !== undefined
  }

  // ── Runs ──────────────────────────────────────────────────────────────────

  run(id: Id): Run | undefined {
    const row = this.db.one<RunRow>('SELECT * FROM runs WHERE id = ?', id)
    return row && toRun(row)
  }
  activeRun(threadId: Id): Run | null {
    const row = this.db.one<RunRow>(`SELECT * FROM runs WHERE thread_id = ? AND status IN ${ACTIVE}`, threadId)
    return row ? toRun(row) : null
  }
  lastRun(threadId: Id): Run | null {
    const row = this.db.one<RunRow>('SELECT * FROM runs WHERE thread_id = ? ORDER BY rowid DESC LIMIT 1', threadId)
    return row ? toRun(row) : null
  }
  /** Oldest first. */
  activeRuns(): (Run & { attempts: number; provider: ProviderId | null })[] {
    return this.db.all<RunRow>(`SELECT * FROM runs WHERE status IN ${ACTIVE} ORDER BY rowid`).map((r) => ({ ...toRun(r), attempts: r.attempts, provider: r.provider }))
  }
  /** The last runs of projects that still say `building` although nothing works on them. */
  unsettledBuilds(): Run[] {
    return this.db
      .all<{ id: Id }>(`SELECT t.id FROM threads t JOIN projects p ON p.id = t.project_id WHERE p.status = 'building' AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.thread_id = t.id AND r.status IN ${ACTIVE})`)
      .flatMap((t) => this.lastRun(t.id) ?? [])
  }
  queuedRuns(): Run[] {
    return this.db.all<RunRow>("SELECT * FROM runs WHERE status = 'queued' ORDER BY rowid").map(toRun)
  }
  /** The index on active runs allows one per thread. */
  addRun(input: NewRun): Run {
    if (this.activeRun(input.threadId)) throw new ApiError('conflict', 'Wait for the current reply, or stop it first.')
    const id = newId('run')
    this.db.insert('runs', { id, thread_id: input.threadId, kind: input.kind, status: 'queued', model_id: input.modelId, provider: input.provider.id, effort: input.effort, fast: Number(input.fast), started_by: input.startedBy, started_at: nowIso() })
    return this.run(id)!
  }
  startRun(id: Id): void {
    this.db.run("UPDATE runs SET status = 'running', attempts = attempts + 1 WHERE id = ?", id)
  }
  /** Saves what changes while a run works. A run that has ended stays as it is. */
  saveProgress(run: Run): void {
    this.db.run(`UPDATE runs SET status = ?, progress = ?, usage = coalesce(?, usage) WHERE id = ? AND status IN ${ACTIVE}`, run.status, run.progress && JSON.stringify(run.progress), run.usage && JSON.stringify(run.usage), run.id)
  }
  /** False when the run had already ended. */
  endRun(id: Id, status: EndStatus, error: Run['error']): boolean {
    return this.db.run(`UPDATE runs SET status = ?, error = ?, progress = NULL, finished_at = ? WHERE id = ? AND status IN ${ACTIVE}`, status, error && JSON.stringify(error), nowIso(), id) > 0
  }
  saveUsage(id: Id, usage: TurnUsage): void {
    this.db.run('UPDATE runs SET usage = ? WHERE id = ?', JSON.stringify(usage), id)
  }
  /** Some providers say only at the end how much fits into a conversation. Until then it is what they last said about the model. */
  contextMax(modelId: string): number | null {
    return this.db.one<{ max: number }>("SELECT json_extract(usage, '$.context.max') AS max FROM runs WHERE model_id = ? AND json_extract(usage, '$.context.max') IS NOT NULL ORDER BY rowid DESC LIMIT 1", modelId)?.max ?? null
  }
  threadUsage(threadId: Id): ThreadUsage {
    return this.db.one<ThreadUsage>(
      `SELECT coalesce(sum(input), 0) AS inputTokens, CASE WHEN count(*) FILTER (WHERE input + output > 0 AND cached IS NULL) = 0 THEN coalesce(sum(cached), 0) END AS cachedTokens, coalesce(sum(output), 0) AS outputTokens, count(*) FILTER (WHERE input + output > 0) AS reported,
         count(*) FILTER (WHERE input + output = 0 AND attempts > 0 AND finished_at IS NOT NULL) AS unreported
       FROM (SELECT attempts, finished_at, coalesce(json_extract(usage, '$.inputTokens'), 0) AS input, json_extract(usage, '$.cachedTokens') AS cached, coalesce(json_extract(usage, '$.outputTokens'), 0) AS output FROM runs WHERE thread_id = ?)`,
      threadId,
    )!
  }
  usage(): { userId: Id; name: string; runs: number; lastRunAt: IsoDate | null }[] {
    const kept = this.db.setting<DeletedRuns>(DELETED_RUNS) ?? {}
    return this.db
      .all<{ id: Id; name: string; runs: number; last: IsoDate | null }>('SELECT u.id, u.name, count(r.id) AS runs, max(r.started_at) AS last FROM users u LEFT JOIN runs r ON r.started_by = u.id WHERE u.removed_at IS NULL GROUP BY u.id ORDER BY u.joined_at')
      .map((u) => {
        const old = kept[u.id]
        return { userId: u.id, name: u.name, runs: u.runs + (old?.runs ?? 0), lastRunAt: [u.last, old?.lastRunAt ?? null].reduce((a, b) => ((a ?? '') > (b ?? '') ? a : b)) }
      })
      .sort((a, b) => b.runs - a.runs)
  }

  // ── Messages ──────────────────────────────────────────────────────────────

  messages(threadId: Id): Message[] {
    return this.db.all<MessageRow>('SELECT * FROM messages WHERE thread_id = ? ORDER BY seq', threadId).map(toMessage)
  }
  /** Adds a message at the end, or replaces the parts of one that is there. */
  saveMessage(m: Message, runId: Id | null): void {
    this.db.run(
      `INSERT INTO messages (id, seq, thread_id, run_id, role, author_id, refs, parts, created_at)
       VALUES (?, (SELECT coalesce(max(seq), 0) + 1 FROM messages WHERE thread_id = ?), ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET parts = excluded.parts`,
      m.id, m.threadId, m.threadId, runId, m.role, m.authorId, JSON.stringify(m.refs), JSON.stringify(m.parts), m.createdAt,
    )
  }
  reply(runId: Id): Message | undefined {
    const row = this.db.one<MessageRow>("SELECT * FROM messages WHERE run_id = ? AND role = 'assistant'", runId)
    return row && toMessage(row)
  }
  /** What a run answers: its own message or, when it continues an earlier run, the last one. */
  request(run: Run): { message: Message | null; continued: boolean } {
    const row = this.db.one<MessageRow>("SELECT * FROM messages WHERE thread_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 1", run.threadId)
    if (!row) return { message: null, continued: false }
    const started = this.db.one('SELECT 1 FROM runs WHERE thread_id = ? AND id <> ? AND attempts > 0 AND rowid >= (SELECT rowid FROM runs WHERE id = ?)', run.threadId, run.id, row.run_id)
    return { message: toMessage(row), continued: row.run_id !== run.id && started !== undefined }
  }

  // ── Confirmations ─────────────────────────────────────────────────────────

  addConfirmation(input: { id: Id; runId: Id; tool: string; args: unknown; expiresAt: IsoDate }): void {
    this.db.insert('confirmations', { id: input.id, run_id: input.runId, tool: input.tool, args: JSON.stringify(input.args), status: 'pending', created_at: nowIso(), expires_at: input.expiresAt })
  }
  confirmation(id: Id): ConfirmationRow | undefined {
    return this.db.one<ConfirmationRow>('SELECT c.*, r.thread_id FROM confirmations c JOIN runs r ON r.id = c.run_id WHERE c.id = ?', id)
  }
  /** False when somebody else was first. */
  closeConfirmation(id: Id, status: 'approved' | 'declined' | 'expired', by: Id | null): boolean {
    return this.db.run("UPDATE confirmations SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'", status, by, nowIso(), id) > 0
  }
  closeConfirmations(runId: Id, status: 'declined' | 'expired'): void {
    this.db.run("UPDATE confirmations SET status = ?, decided_at = ? WHERE run_id = ? AND status = 'pending'", status, nowIso(), runId)
  }

  // ── Audit trail ───────────────────────────────────────────────────────────

  /** What a run did, for finding out later why. Nothing reads it to decide anything. */
  event(runId: Id, type: string, data: Record<string, unknown>): void {
    this.db.run('INSERT INTO run_events (run_id, type, data, created_at) SELECT id, ?, ?, ? FROM runs WHERE id = ? AND (SELECT count(*) FROM run_events WHERE run_id = runs.id) < ?', type, JSON.stringify(data), nowIso(), runId, EVENTS_PER_RUN)
  }
  events(runId: Id): { type: string; data: Record<string, unknown> }[] {
    return this.db.all<{ type: string; data: string }>('SELECT type, data FROM run_events WHERE run_id = ? ORDER BY seq', runId).map((e) => ({ type: e.type, data: JSON.parse(e.data) as Record<string, unknown> }))
  }
  deleteOldEvents(now = Date.now()): number {
    return this.db.run('DELETE FROM run_events WHERE created_at < ?', new Date(now - EVENTS_KEPT_MS).toISOString())
  }
}
