import { ApiError, type AssetRef, type ConfirmationPart, type Id, type ToolPart } from '@pageflow/shared'
import { z } from 'zod'
import type { Logger } from '../log'
import { ToolError, type AnyTool, type BoundTool, type ChangeTool, type RunScope, type ToolContent, type ToolOutput } from './contract'

/** What the model sees of one call at most. Tools that read a lot offer ranges. */
export const MAX_TOOL_TEXT = 60_000
const MAX_LOGGED_ARGS = 2000

export type Card = Pick<ConfirmationPart, 'kind' | 'title' | 'confirmLabel' | 'details' | 'target'>
/** `args` are the stored ones the member saw. */
export type Answer = { status: 'approved'; args: unknown; by: Id } | { status: 'declined' | 'expired' | 'ended' }
type Args = Record<string, unknown>

/** The run a tool works for. The queue implements it. */
export interface ToolHost {
  /** With permissions as they are now. Throws and ends the run when its member may no longer use AI. `approvedBy` can only take rights away. */
  scope: (approvedBy?: Id) => RunScope
  /** Assets this thread may change without asking. */
  mayChange: (ref: AssetRef) => boolean
  ask: (tool: string, args: unknown, card: Card) => Promise<Answer>
  startTool: (part: Pick<ToolPart, 'label' | 'detail' | 'target'>) => Id
  /** `once` is for the member alone and must not be stored. */
  endTool: (id: Id, patch: Partial<Omit<ToolPart, 'once'>> & Pick<ToolPart, 'status'>, once?: string) => void
  event: (type: string, data: Record<string, unknown>) => void
  signal: AbortSignal
  log: Logger
}

type Result = Awaited<ReturnType<BoundTool['call']>>
const refuse = (text: string): Result => ({ content: [{ type: 'text', text }], isError: true })
const ENDED = 'This run has ended. Stop here.'
const TOLD: Record<'declined' | 'expired' | 'ended', string> = {
  declined: 'The member declined this. Nothing was changed. Don’t try it again or look for another way to do it. Ask what they want instead.',
  expired: 'Nobody answered in time, so nothing was changed. Don’t ask again in this reply. Say what you wanted to do, and that they can ask for it again.',
  ended: ENDED,
}

/** Text in all parts together stays within `max`. */
export function boundContent(content: ToolContent[], max = MAX_TOOL_TEXT): ToolContent[] {
  let left = max
  return content.flatMap((c): ToolContent[] => {
    if (c.type !== 'text') return [c]
    if (left <= 0) return []
    const cut = c.text.length - left
    const text = cut > 0 ? `${c.text.slice(0, left)}\n…[${cut} more characters were cut off. Ask for a smaller part.]` : c.text
    left -= c.text.length
    return [{ type: 'text', text }]
  })
}

const problems = (e: z.ZodError) => e.issues.slice(0, 12).map((i) => `- ${i.path.length ? i.path.join('.') : 'arguments'}: ${i.message}`).join('\n')
/** A tool that hangs must not keep the provider waiting after the run has ended. */
function untilAborted<T>(signal: AbortSignal, work: Promise<T>, ended: T): Promise<T> {
  const { promise, resolve } = Promise.withResolvers<T>()
  const stop = () => resolve(ended)
  if (signal.aborted) stop()
  signal.addEventListener('abort', stop, { once: true })
  return Promise.race([work, promise]).finally(() => signal.removeEventListener('abort', stop))
}
const loggedArgs = (args: unknown) => {
  const json = JSON.stringify(args) ?? 'null'
  return json.length > MAX_LOGGED_ARGS ? `${json.slice(0, MAX_LOGGED_ARGS)}…` : json
}

/** Makes tools ready for a provider. Every call checks arguments, permissions and consent, and never throws. */
export function bindTools(tools: readonly AnyTool[], host: ToolHost): BoundTool[] {
  // Changes happen one after another, so there is one question at a time and each sees the result of the last.
  let last: Promise<unknown> = Promise.resolve()
  const inTurn = (work: () => Promise<Result>): Promise<Result> => {
    const next = last.then(work)
    last = next
    return next
  }
  const declined = new Set<string>()
  let unanswered = false

  /** Asks if it has to. Returns the arguments and scope to run with, or what to tell the model. */
  async function consent(tool: ChangeTool, args: Args): Promise<{ args: Args; scope: RunScope } | Result> {
    const scope = host.scope()
    const target = tool.target(args, scope)
    if (tool.effect === 'write' && (target === null || host.mayChange(target))) return { args, scope }
    if (target === null) throw new Error(`${tool.name} always needs a confirmation but has no target.`)
    const key = JSON.stringify([tool.name, args])
    if (declined.has(key)) return refuse(TOLD.declined)
    if (unanswered) return refuse(TOLD.expired)
    const answer = await host.ask(tool.name, args, { kind: tool.effect, target, ...tool.confirm(args, scope) })
    if (answer.status !== 'approved') {
      if (answer.status === 'declined') declined.add(key)
      if (answer.status === 'expired') unanswered = true
      return refuse(TOLD[answer.status])
    }
    // Minutes may have passed: look at everything again, and use what the member saw.
    const approved = answer.args as Args
    const now = host.scope(answer.by)
    const still = tool.target(approved, now)
    if (still?.kind !== target.kind || still.id !== target.id) throw new ToolError('What this would change is different now, so nothing was done. Look at it again first.')
    return { args: approved, scope: now }
  }

  async function perform(tool: AnyTool, parsed: Args): Promise<Result> {
    if (host.signal.aborted) return refuse(ENDED)
    let part: Id | null = null
    let label = ''
    const started = Date.now()
    const done = (ok: boolean, detail: string) => host.event('tool', { tool: tool.name, args: loggedArgs(parsed), ok, detail: detail.slice(0, 300), ms: Date.now() - started })
    try {
      label = tool.label(parsed)
      const go = tool.effect === 'read' ? { args: parsed, scope: host.scope() } : await consent(tool, parsed)
      if (!('scope' in go)) {
        done(false, 'not approved')
        return go
      }
      if (host.signal.aborted) return refuse(ENDED)
      part = host.startTool({ label, detail: '', target: null })
      const output: ToolOutput = await tool.run(go.args, go.scope)
      host.endTool(part, { status: 'done', detail: output.detail ?? '', target: output.target ?? null }, output.once)
      done(true, output.detail ?? '')
      return { content: boundContent(output.content), isError: false }
    } catch (err) {
      if (host.signal.aborted) return refuse(ENDED)
      const expected = err instanceof ToolError || err instanceof ApiError
      if (!expected) host.log.error('an AI tool failed', { tool: tool.name, err })
      const shown = expected ? err.message : 'Something went wrong.'
      part ??= host.startTool({ label: label || tool.name, detail: '', target: null })
      host.endTool(part, { status: 'error', detail: (err instanceof ToolError ? err.shown : shown).slice(0, 300) })
      done(false, shown)
      const fields = err instanceof ApiError ? Object.entries(err.fields).map(([name, text]) => `\n- ${name}: ${text}`).join('') : ''
      return { content: boundContent([{ type: 'text', text: expected ? `${shown}${fields}` : `${tool.name} failed because of a problem on the server. Try once more at most, then say that it didn’t work.` }]), isError: true }
    }
  }

  return tools.map((tool) => {
    const schema = z.strictObject(tool.input as z.ZodRawShape)
    return {
      name: tool.name,
      description: tool.description,
      shape: tool.input as z.ZodRawShape,
      jsonSchema: advertisedSchema(schema),
      readOnly: tool.effect === 'read',
      async call(args) {
        const parsed = schema.safeParse(args ?? {})
        if (!parsed.success) {
          host.event('tool', { tool: tool.name, args: loggedArgs(args), ok: false, detail: 'invalid arguments' })
          return refuse(`These arguments for ${tool.name} aren’t valid. Fix them and call it again.\n${problems(parsed.error)}`)
        }
        return untilAborted(host.signal, tool.effect === 'read' ? perform(tool, parsed.data) : inTurn(() => perform(tool, parsed.data)), refuse(ENDED))
      },
    }
  })
}

// ── The schema a model sees ───────────────────────────────────────────────

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Leaves out what every turn would pay for without telling the model anything. */
function compact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(compact)
  if (!isObject(value)) return value
  const out: Json = {}
  for (const [key, v] of Object.entries(value)) {
    if (key === '$schema' || ((key === 'maximum' || key === 'minimum') && Math.abs(v as number) === Number.MAX_SAFE_INTEGER)) continue
    // Keys of `properties` are names, not keywords.
    out[key] = key === 'properties' && isObject(v) ? Object.fromEntries(Object.entries(v).map(([name, p]) => [name, compact(p)])) : compact(v)
  }
  return out
}
export const advertisedSchema = (schema: z.ZodType): Json => compact(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' })) as Json
