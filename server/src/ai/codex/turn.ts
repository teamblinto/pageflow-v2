import { createHash } from 'node:crypto'
import type { Logger } from '../../log'
import { errorText } from '../../util'
import type { BoundTool, ProviderTurn, TurnErrorCode, TurnInput, TurnOutcome, TurnUsage } from '../contract'
import { CodexError, type AppServer } from './appServer'
import { hideSecrets } from '../secrets'
import { json, number, text, type Json } from '../json'

/** What a turn may consist of. Anything else would be a tool of Codex's own. */
const ITEMS = new Set(['userMessage', 'agentMessage', 'reasoning', 'plan', 'dynamicToolCall', 'functionCallOutput', 'contextCompaction'])
const INTERRUPT_MS = 4000

/**
 * Codex keeps the tools a thread was started with. The id we remember says which they were, so
 * a conversation from before an update starts again with the new ones.
 */
const sessionId = (threadId: string, toolset: string) => `${threadId}:${toolset}`
export const threadIdOf = (session: string) => session.split(':')[0] ?? ''
const specs = (tools: readonly BoundTool[]) => tools.map((t) => ({ type: 'function', name: t.name, description: t.description, inputSchema: t.jsonSchema }))

/** Repeated for every turn: no computer to work on, and nobody to ask for one. */
const CONTAINED = { approvalPolicy: 'never', environments: [] }

type Failure = { code: TurnErrorCode; message: string; resetsAt?: string }

export function codexFailure(error: Json, { codex: limits = {}, ...models }: Record<string, Json>): Failure {
  const info = error['codexErrorInfo']
  const kind = text(info) || (Object.keys(json(info))[0] ?? '')
  const status = number(json(json(info)[kind])['httpStatusCode'])
  const said = `${text(error['message'])} ${text(error['additionalDetails'])}`.trim()
  if (kind === 'unauthorized' || status === 401 || /\b401\b|unauthori[sz]ed|not logged in|(log|sign) in again|refresh token/i.test(said)) return { code: 'signed_out', message: said || 'Not signed in' }
  if (kind === 'usageLimitExceeded' || /usage limit|hit your limit|quota/i.test(said) || limits['rateLimitReachedType']) {
    // The plan has room, so it was the allowance of this model.
    const modelOnly = !isFull(limits) && Object.values(models).some(isFull)
    const resetsAt = modelOnly ? null : resetTime(limits)
    return { code: modelOnly ? 'model_limit' : 'limit', message: said || 'Usage limit reached', ...(resetsAt ? { resetsAt } : {}) }
  }
  return { code: 'provider', message: said || 'Codex reported an error' }
}
const fullWindows = (limits: Json) => [json(limits['primary']), json(limits['secondary'])].filter((w) => number(w['usedPercent']) >= 100)
const isFull = (limits: Json) => Boolean(limits['rateLimitReachedType']) || fullWindows(limits).length > 0
/** A plan has a short and a long window. All that are full have to reset. */
function resetTime(limits: Json): string | null {
  const last = Math.max(0, ...fullWindows(limits).map((w) => number(w['resetsAt'])))
  return last ? new Date(last * 1000).toISOString() : null
}

/** One turn in a thread of the shared server. */
export function startCodexTurn(input: TurnInput, o: { server: AppServer; model: () => Promise<string>; fastTier: string | null; limits: () => Record<string, Json>; /** What each thread had used in all, for every turn of this provider. */ totals: Map<string, number>; log: Logger }): ProviderTurn {
  const { server, log } = o
  const { promise: done, resolve } = Promise.withResolvers<TurnOutcome>()
  const tools = new Map(input.tools.map((t) => [t.name, t]))
  let usage: TurnUsage | null = null
  const streamed = new Set<string>()
  let threadId = ''
  let turnId = ''
  let ended = false
  let interrupted = false
  let calls = 0
  let lastError: Json = {}

  const finish = (outcome: TurnOutcome) => {
    if (ended) return
    ended = true
    stopListening()
    resolve({ ...outcome, ...(usage ? { usage } : {}) })
  }
  const fail = (error: Failure) => finish(interrupted ? { status: 'interrupted' } : { status: 'failed', error })

  /** Resolves when Codex has confirmed it. The end of the turn comes as a notification. */
  const interrupt = async () => {
    if (turnId) await server.request('turn/interrupt', { threadId, turnId }, INTERRUPT_MS)
  }
  const cancel = () => {
    interrupt().catch((err: unknown) => {
      // The turn was already over.
      if (err instanceof CodexError) return
      log.warn('Codex didn’t stop a turn', { err: hideSecrets(errorText(err)) })
      // It would go on working, and spending, without anybody listening.
      void server.restart()
    })
  }

  async function callTool(params: Json): Promise<Json> {
    const tool = params['namespace'] ? undefined : tools.get(text(params['tool']))
    if (++calls > input.maxTurns) {
      fail({ code: 'max_turns', message: 'Too many steps' })
      cancel()
    }
    if (!tool || ended || interrupted) return { contentItems: [{ type: 'inputText', text: 'This tool isn’t available.' }], success: false }
    const { content, isError } = await tool.call(params['arguments'] ?? {})
    return { contentItems: content.map((c) => (c.type === 'text' ? { type: 'inputText', text: c.text } : { type: 'inputImage', imageUrl: `data:${c.mimeType};base64,${c.data}` })), success: !isError }
  }

  /** A request that was refused reports the numbers of the one before it again, and so does a conversation that is opened again. */
  function isRepeated(p: Json): boolean {
    const id = text(p['threadId'])
    const total = number(json(json(p['tokenUsage'])['total'])['totalTokens'])
    const before = o.totals.get(id)
    if (total) o.totals.set(id, total)
    return total > 0 && total === before
  }
  function notify(method: string, p: Json): void {
    const isUsage = method === 'thread/tokenUsage/updated'
    // The numbers of an old conversation can come before the answer that opens it.
    const repeated = isUsage && p['threadId'] === (threadId || threadIdOf(input.resumeSessionId ?? '')) && isRepeated(p)
    if (!threadId || p['threadId'] !== threadId) return
    const item = json(p['item'])
    const say = (messageId: string, words: string) => input.onEvent({ type: 'text', messageId, text: words })
    switch (method) {
      case 'item/agentMessage/delta':
        streamed.add(text(p['itemId']))
        return say(text(p['itemId']), text(p['delta']))
      case 'item/completed':
        if (item['type'] === 'agentMessage' && !streamed.has(text(item['id']))) return say(text(item['id']), text(item['text']))
        break
      case 'item/started':
        if (ITEMS.has(text(item['type']))) break
        log.error('a Codex turn was refused', { item: item['type'] })
        fail({ code: 'provider', message: `Codex used a tool it shouldn’t have: ${text(item['type'])}` })
        return cancel()
      case 'turn/started':
        // It can come before the answer to our request.
        turnId = text(json(p['turn'])['id']) || turnId
        break
      case 'thread/tokenUsage/updated': {
        if (repeated || (p['turnId'] && p['turnId'] !== turnId)) return
        const now = json(p['tokenUsage'])
        const last = json(now['last'])
        const before = { inputTokens: 0, cachedTokens: 0, outputTokens: 0, turns: 0, ...usage }
        const total = number(last['totalTokens'])
        usage = {
          inputTokens: before.inputTokens + number(last['inputTokens']),
          cachedTokens: before.cachedTokens + number(last['cachedInputTokens']),
          outputTokens: before.outputTokens + number(last['outputTokens']),
          turns: before.turns + 1,
          ...(total ? { context: { used: total, max: number(now['modelContextWindow']) || null } } : {}),
        }
        return input.onEvent({ type: 'usage', usage })
      }
      case 'error':
        if (!p['willRetry']) lastError = json(p['error'])
        break
      case 'turn/completed': {
        const { status, error } = json(p['turn'])
        if (status === 'completed') return finish({ status: 'done' })
        if (status === 'interrupted') return finish({ status: 'interrupted' })
        return fail(codexFailure(error ? json(error) : lastError, o.limits()))
      }
    }
    // Without text it says that the model is busy.
    say('', '')
  }
  const stopListening = server.listen({
    notify,
    toolCall: (params) => (threadId && params['threadId'] === threadId ? callTool(params) : null),
    exit: () => fail({ code: 'crashed', message: 'Codex has ended' }),
  })

  /** Returns the id to remember, or null when the old conversation can't go on. */
  async function open(model: string): Promise<string | null> {
    const dynamicTools = specs(input.tools)
    const toolset = createHash('sha256').update(JSON.stringify(dynamicTools)).digest('hex').slice(0, 16)
    const common = { cwd: input.cwd, model, sandbox: 'read-only', approvalPolicy: 'never', developerInstructions: input.webSearch ? `${input.system}\n\nYou can’t search the web here.` : input.system }
    const { resumeSessionId: session } = input
    let answer: Json
    if (session === null) answer = await server.request('thread/start', { ...common, ...CONTAINED, dynamicTools, ephemeral: false, serviceName: 'pageflow' })
    else if (session !== sessionId(threadIdOf(session), toolset)) return null
    else {
      try {
        answer = await server.request('thread/resume', { ...common, threadId: threadIdOf(session), excludeTurns: true })
      } catch (err) {
        if (err instanceof CodexError) return null
        throw err
      }
    }
    threadId = text(json(answer['thread'])['id'])
    return threadId ? sessionId(threadId, toolset) : null
  }
  async function play(): Promise<void> {
    const model = await o.model()
    const session = await open(model)
    if (interrupted) return finish({ status: 'interrupted' })
    if (session === null) return fail({ code: input.resumeSessionId ? 'resume_failed' : 'provider', message: 'Codex couldn’t open the conversation' })
    input.onEvent({ type: 'session', sessionId: session })
    const started = await server.request('turn/start', { ...CONTAINED, threadId, model, ...(input.effort ? { effort: input.effort } : {}), ...(o.fastTier ? { serviceTierForTurn: input.fast ? o.fastTier : 'default' } : {}), input: [{ type: 'text', text: input.prompt, text_elements: [] }] })
    turnId = text(json(started['turn'])['id'])
    // Stopped or refused before we knew what to stop.
    if (interrupted || (ended && calls > input.maxTurns)) cancel()
  }
  play().catch((err: unknown) => fail(err instanceof CodexError ? codexFailure({ ...json(err.data), message: err.message }, o.limits()) : { code: 'crashed', message: errorText(err) }))

  return {
    done,
    async interrupt() {
      interrupted = true
      await interrupt()
    },
    kill() {
      interrupted = true
      if (!ended) cancel()
      finish({ status: 'interrupted' })
    },
  }
}
