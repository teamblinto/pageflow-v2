import { ApiError, type AssetRef, type Id, type Run } from '@pageflow/shared'
import type { Actor } from '../http/context'
import { invalid } from '../http/errors'
import type { Core, Threads } from '../services'
import { newId, nowIso } from '../util'
import type { Providers } from './providers'
import type { RunQueue } from './queue'
import type { AiStore, ThreadRow } from './store'

const CAN_CONTINUE = new Set<Run['status']>(['interrupted', 'failed', 'stopped'])

export function chatTitle(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 48 ? `${line.slice(0, 47).trimEnd()}…` : line
}

export function createThreads(s: Core, { store, queue, providers, cleanUp }: { store: AiStore; queue: RunQueue; providers: Providers; cleanUp: () => Promise<void> }): Threads {
  const { db, bus, audit, log } = s

  /** Labels come from the database, so a message can't call an asset something else. */
  function currentRefs(refs: AssetRef[]): AssetRef[] {
    const unique = new Map(refs.map((r) => [`${r.kind} ${r.id}`, r]))
    return [...unique.values()].map((r) => {
      const ref = store.currentRef(r.kind, r.id)
      if (!ref) throw new ApiError('not_found', `“${r.label}” doesn’t exist any more. Remove it from your message.`)
      return ref
    })
  }
  /** Stores a message and queues the run that answers it. Call it in a transaction. */
  function post(actor: Actor, threadId: Id, input: { text: string; refs: AssetRef[]; modelId: string; kind: Run['kind'] }): void {
    const text = input.text.trim()
    if (!text) throw invalid({ text: 'Write a message first.' })
    const refs = currentRefs(input.refs)
    const run = queue.add({ threadId, kind: input.kind, modelId: input.modelId, startedBy: actor.userId })
    for (const ref of refs) store.addRef(threadId, ref, 'mentioned')
    store.saveMessage({ id: newId('msg'), threadId, role: 'user', authorId: actor.userId, refs, parts: [{ type: 'text', text }], createdAt: nowIso(), runId: null }, run.id)
    store.touch(threadId)
  }

  const canSee = (actor: Actor, t: ThreadRow | undefined): t is ThreadRow => t !== undefined && (t.kind === 'build' || t.owner_id === actor.userId)
  const visible = (actor: Actor, id: Id): ThreadRow => {
    const thread = store.thread(id)
    if (!canSee(actor, thread)) throw new ApiError('not_found', 'This chat doesn’t exist.')
    return thread
  }
  const visibleRun = (actor: Actor, runId: Id): Run => {
    const run = store.run(runId)
    if (!run || !canSee(actor, store.thread(run.threadId))) throw new ApiError('not_found', 'This reply doesn’t exist.')
    return run
  }
  const assertChat = (actor: Actor, id: Id) => {
    if (visible(actor, id).kind === 'build') throw new ApiError('forbidden', 'This conversation belongs to its project.')
  }
  const snapshot = (actor: Actor, id: Id) => queue.detail(visible(actor, id))

  return {
    list: (actor) => store.chats(actor.userId),
    get: snapshot,
    snapshot,

    create: (actor, input) => {
      providers.assertUsable(actor, input.modelId)
      return db.tx(() => {
        const id = store.createThread({ kind: 'chat', projectId: null, ownerId: actor.userId, title: chatTitle(input.text) })
        post(actor, id, { ...input, kind: 'chat' })
        return snapshot(actor, id)
      })
    },
    send: (actor, id, { fix, ...input }) => {
      const { kind } = visible(actor, id)
      providers.assertUsable(actor, input.modelId)
      return db.tx(() => {
        post(actor, id, { ...input, kind: kind === 'chat' ? 'chat' : fix ? 'fix' : 'change' })
        return snapshot(actor, id)
      })
    },
    rename: (actor, id, title) =>
      db.tx(() => {
        assertChat(actor, id)
        store.rename(id, title.trim() || 'Untitled chat')
        bus.change('threads', id, actor.userId)
      }),
    remove: (actor, id) => {
      db.tx(() => {
        assertChat(actor, id)
        const active = store.activeRun(id)
        if (active) queue.stop(active.id)
        store.deleteThread(id)
        audit.record(actor.userId, 'chat.deleted', { kind: 'thread', id })
        bus.change('threads', id, actor.userId)
        bus.thread(id, { t: 'gone', threadId: id })
      })
      void queue
        .released(id)
        .then(cleanUp)
        .catch((err: unknown) => log.warn('a deleted chat’s files are still there', { threadId: id, err }))
    },

    stop: (actor, runId) => {
      visibleRun(actor, runId)
      queue.stop(runId)
    },
    continueRun: (actor, runId) => {
      const { threadId, kind, modelId, status } = visibleRun(actor, runId)
      if (store.lastRun(threadId)?.id !== runId || !CAN_CONTINUE.has(status)) throw new ApiError('conflict', 'This reply can’t be continued. Send a message instead.')
      providers.assertUsable(actor, modelId)
      db.tx(() => void queue.add({ threadId, kind, modelId, startedBy: actor.userId }))
    },
    /** A chat's author, or any member in a project. What the approver may do limits the action itself. */
    decide: (actor, confirmationId, approve) => {
      const row = store.confirmation(confirmationId)
      if (!row || !canSee(actor, store.thread(row.thread_id))) throw new ApiError('not_found', 'This request doesn’t exist.')
      queue.answer(confirmationId, approve, actor.userId)
    },

    openBuild: (actor, { projectId, title, prompt }) =>
      db.tx(() => {
        const id = store.createThread({ kind: 'build', projectId, ownerId: actor.userId, title })
        if (prompt !== null) {
          const modelId = providers.defaultModel()
          providers.assertUsable(actor, modelId)
          post(actor, id, { text: prompt, refs: [], modelId, kind: 'build' })
        }
        return id
      }),
    stopRuns: (of) =>
      db.tx(() => {
        const thread = 'projectId' in of ? store.buildThread(of.projectId) : undefined
        for (const run of store.activeRuns()) if ('userId' in of ? run.startedBy === of.userId : run.threadId === thread?.id) queue.stop(run.id)
        if (thread && !store.thread(thread.id)) bus.thread(thread.id, { t: 'gone', threadId: thread.id })
      }),
  }
}
