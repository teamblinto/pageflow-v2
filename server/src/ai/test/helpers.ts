import { ApiError, type ConfirmationPart, type Id, type ServerMessage, type ThreadDetail, type ToolPart } from '@pageflow/shared'
import { z } from 'zod'
import { createFakeProvider, type FakeProvider, type FakeScript } from '../../../test/fakeProvider'
import { setup, type TestContext } from '../../../test/helpers'
import type { Actor } from '../../http/context'
import { nowIso } from '../../util'
import { defineTool, type AnyTool, type RunProfile, type RunProfiles } from '../contract'
import type { RunLimits } from '../queue'
import { createRuntime } from '../runtime'

export interface AiTest extends TestContext {
  fake: FakeProvider
  codex: FakeProvider
  runtime: ReturnType<typeof createRuntime>
  /** Calls of the test tools that really did something, in order. */
  did: string[]
  ask: (text: string, as?: Actor) => ThreadDetail
  until: (threadId: Id, check: (t: ThreadDetail) => boolean, as?: Actor) => Promise<ThreadDetail>
  /** The reply once its run has ended. */
  settled: (threadId: Id, as?: Actor) => Promise<ThreadDetail>
}

const id = z.string()
const exists = (t: TestContext, projectId: Id) => {
  const row = t.db.one<{ name: string }>('SELECT name FROM projects WHERE id = ? AND deleted_at IS NULL', projectId)
  if (!row) throw new ApiError('not_found', 'This project doesn’t exist or was deleted.')
  return { kind: 'project' as const, id: projectId, label: row.name }
}
/** One small tool for each effect. */
export function testTools(t: TestContext, did: string[]): AnyTool[] {
  const card = (args: { id: string; to?: string }) => ({ title: `Change ${args.id}?`, confirmLabel: 'Change', details: [{ label: 'To', value: args.to ?? '' }] })
  return [
    defineTool({ name: 'read', effect: 'read', description: 'Reads.', input: { n: z.number().int().min(1) }, label: () => 'Reading', run: ({ n }) => ({ content: [{ type: 'text', text: 'x'.repeat(n) }], detail: `${n} letters` }) }),
    defineTool({
      name: 'create', effect: 'write', description: 'Creates.', input: { name: z.string() }, label: () => 'Creating', target: () => null, confirm: () => card({ id: '' }),
      run: ({ name }, scope) => {
        const ref = addProject(t, name)
        scope.created(ref)
        did.push(`create ${name}`)
        return { content: [{ type: 'text', text: ref.id }], target: ref }
      },
    }),
    defineTool({
      name: 'edit', effect: 'write', description: 'Edits.', input: { id, to: z.string() }, label: () => 'Editing', target: (a) => exists(t, a.id), confirm: card,
      run: ({ id: project, to }, scope) => {
        did.push(`edit ${project} ${to} as ${scope.actor.role}`)
        return { content: [{ type: 'text', text: 'ok' }], detail: to }
      },
    }),
    defineTool({
      name: 'delete', effect: 'destructive', description: 'Deletes.', input: { id }, label: () => 'Deleting', target: (a) => exists(t, a.id), confirm: card,
      run: ({ id: project }, scope) => {
        did.push(`delete ${project} as ${scope.actor.role}`)
        return { content: [{ type: 'text', text: 'deleted' }] }
      },
    }),
    defineTool({ name: 'refuse', effect: 'read', description: 'Refuses.', input: {}, label: () => 'Refusing', run: () => Promise.reject(new ApiError('invalid', 'Not like this.', { name: 'Too long' })) }),
    defineTool({ name: 'crash', effect: 'read', description: 'Crashes.', input: {}, label: () => 'Crashing', run: () => Promise.reject(new Error('secret path C:/home')) }),
    defineTool({ name: 'hang', effect: 'read', description: 'Never ends.', input: {}, label: () => 'Hanging', run: () => new Promise(() => undefined) }),
  ]
}

let projects = 0
export function addProject(t: TestContext, name: string, o: { deleted?: boolean } = {}) {
  const projectId = `prj_test${++projects}`
  t.db.insert('projects', {
    id: projectId, name, status: 'ready', step: 'review', brief: '{}', rev: 1, draft_rev: 1, checks: '[]',
    created_by: t.owner.userId, created_at: nowIso(), updated_by: t.owner.userId, updated_at: nowIso(),
    ...(o.deleted ? { deleted_at: nowIso(), deleted_by: t.owner.userId } : {}),
  })
  return { kind: 'project' as const, id: projectId, label: name }
}

export function setupAi(o: { script?: FakeScript; limits?: Partial<RunLimits>; env?: Record<string, string>; build?: Partial<RunProfile>; chat?: Partial<RunProfile>; fake?: FakeProvider } = {}): AiTest {
  const fake = o.fake ?? createFakeProvider(o.script ? { script: o.script } : {})
  const codex = createFakeProvider({ id: 'codex', connected: false })
  const t = setup({ providers: [fake, codex], env: o.env ?? {} })
  const did: string[] = []
  const tools = testTools(t, did)
  const base: RunProfile = { setup: (_scope, input) => ({ system: 'system', prompt: input.history ? `${input.history}\n---\n${input.text}` : input.text, tools, webSearch: false }) }
  const profiles: RunProfiles = { build: { ...base, ...o.build }, chat: { ...base, ...o.chat } }
  const runtime = createRuntime(t, { profiles, limits: { graceMs: 100, ...o.limits } })
  Object.assign(t, { ai: runtime.ai, threads: runtime.threads })

  const until = async (threadId: Id, check: (d: ThreadDetail) => boolean, as = t.owner) => {
    const deadline = Date.now() + 8000
    for (;;) {
      const thread = t.threads.snapshot(as, threadId)
      if (check(thread)) return thread
      if (Date.now() > deadline) throw new Error(`Waited too long. The thread is ${JSON.stringify(thread.lastRun)} ${JSON.stringify(thread.messages.at(-1)?.parts)}`)
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
  }
  return Object.assign(t, {
    fake, codex, runtime, did, until,
    ask: (text: string, as = t.owner) => t.threads.create(as, { text, refs: [], modelId: 'claude-opus' }) as ThreadDetail,
    settled: (threadId: Id, as = t.owner) => until(threadId, (d) => d.activeRun === null && d.lastRun !== null, as),
  })
}

export const reply = (t: ThreadDetail) => t.messages.findLast((m) => m.role === 'assistant')
export const textOf = (t: ThreadDetail) => reply(t)?.parts.map((p) => (p.type === 'text' ? p.text : '')).join('|') ?? ''
export const toolsOf = (t: ThreadDetail) => (reply(t)?.parts ?? []).filter((p): p is ToolPart => p.type === 'tool')
export const cardOf = (t: ThreadDetail) => reply(t)?.parts.find((p): p is ConfirmationPart => p.type === 'confirmation')
export const isWaiting = (t: ThreadDetail) => t.activeRun?.status === 'waiting'

/** What a browser shows: the last snapshot with every live message put into it. */
export function watch(t: TestContext, threadId: Id) {
  let view = t.threads.snapshot(t.owner, threadId)
  const seen: ServerMessage[] = []
  const stop = t.bus.on((e) => {
    if (e.kind !== 'thread' || e.threadId !== threadId) return
    const { message: m } = e
    seen.push(m)
    if (m.t === 'thread') view = m.thread
    else if (m.t === 'live') view = { ...view, activeRun: m.run, lastRun: m.run, messages: m.message ? [...view.messages.filter((x) => x.id !== m.message?.id), m.message] : view.messages }
  })
  return { seen, stop, view: () => view }
}
