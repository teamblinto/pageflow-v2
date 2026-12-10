import type { LimitWindow } from '@pageflow/shared'
import type { TurnErrorCode, TurnEvent, TurnOutcome, TurnUsage } from '../contract'
import { json, list, number, text, type Json } from '../json'
import { claudeLimitEvent, claudeRejection } from './account'
import { SERVER } from './options'

const SIGNED_OUT = new Set(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required'])
/** The plan doesn't include this model, or conversations this long. The other models go on. */
const NEEDS_CREDITS = new Set(['model_requires_usage_credits', 'long_context_credits_required'])

/**
 * Turns the Agent SDK's messages into events and decides how a turn ended. The first message
 * says what the model was given. A tool, server or way of paying we didn't ask for ends the
 * turn before the model can use it. Ported from bitz and tested with a recorded run.
 */
export class ClaudeMapper {
  /** Set when the turn must be ended at once. */
  refused: { code: TurnErrorCode; message: string } | null = null
  #result: Json | null = null
  #limit: ReturnType<typeof claudeRejection> = null
  #error = ''
  #needsCredits = false
  #messageId = ''
  /** What each answer used. */
  readonly #answers = new Map<string, Counted>()
  #context: number | null = null
  #model = ''
  readonly #streamed = new Set<string>()
  readonly #searches = new Map<string, string>()

  constructor(
    private readonly expected: readonly string[],
    private readonly emit: (e: TurnEvent) => void,
    private readonly onLimits: (windows: LimitWindow[]) => void = () => undefined,
  ) {}

  get finished(): boolean {
    return this.#result !== null
  }

  push(raw: unknown): void {
    const m = json(raw)
    if (m['parent_tool_use_id']) return
    if (m['type'] === 'system' && m['subtype'] === 'init') this.#init(m)
    else if (m['type'] === 'stream_event') this.#stream(json(m['event']), text(m['api_message_id']))
    else if (m['type'] === 'assistant') this.#assistant(m)
    else if (m['type'] === 'user') this.#toolResults(list(json(m['message'])['content']))
    else if (m['type'] === 'result') this.#result = m
    else if (m['type'] === 'system' && m['subtype'] === 'compact_boundary') {
      const left = number(json(m['compact_metadata'])['post_tokens'])
      if (left) this.#used(left)
    } else if (m['type'] === 'rate_limit_event') {
      const info = json(m['rate_limit_info'])
      this.#limit = claudeRejection(info) ?? this.#limit
      this.onLimits(claudeLimitEvent(info))
    }
  }

  #init(m: Json): void {
    const tools = list(m['tools']).map(text).filter((t) => !this.expected.includes(t))
    const servers = list(m['mcp_servers']).map((s) => text(json(s)['name'])).filter((s) => s !== SERVER)
    // The CLI has a few of its own, which add no tools.
    const plugins = list(m['plugins']).map(json).filter((p) => p['path'] !== 'builtin').map((p) => text(p['name']))
    const extra = [...tools, ...servers.map((s) => `server ${s}`), ...plugins.map((p) => `plugin ${p}`)]
    const payment = text(m['apiKeySource'])
    if (extra.length) this.refused = { code: 'provider', message: `The CLI offered the model something unexpected: ${extra.join(', ')}` }
    else if (payment !== 'none') this.refused = { code: 'wrong_billing', message: `The CLI would pay with “${payment}”` }
    else this.emit({ type: 'session', sessionId: text(m['session_id']) })
  }
  #stream(e: Json, apiId: string): void {
    this.#messageId = apiId || text(json(e['message'])['id']) || this.#messageId
    if (e['type'] === 'message_start') this.#count(this.#messageId, json(e['message'])['usage'], json(e['message'])['model'])
    if (e['type'] === 'message_delta') this.#count(this.#messageId, e['usage'])
    const delta = json(e['delta'])
    const words = delta['type'] === 'text_delta' ? text(delta['text']) : ''
    if (words) this.#streamed.add(this.#messageId)
    // Without text it still says that the model is busy, for example thinking.
    this.emit({ type: 'text', messageId: this.#messageId, text: words })
  }
  #assistant(m: Json): void {
    // The CLI writes its own errors as if the model had said them.
    if (m['error']) {
      this.#error = text(m['error'])
      this.#needsCredits = NEEDS_CREDITS.has(text(m['api_error']))
      return
    }
    const message = json(m['message'])
    const id = text(message['id'])
    if (!this.#answers.has(id) && message['model'] !== '<synthetic>') this.#count(id, message['usage'], message['model'])
    for (const block of list(message['content']).map(json)) {
      if (block['type'] === 'text' && !this.#streamed.has(id)) this.emit({ type: 'text', messageId: id, text: text(block['text']) })
      if (block['type'] === 'tool_use' && block['name'] === 'WebSearch') {
        const query = text(json(block['input'])['query'])
        this.#searches.set(text(block['id']), query)
        this.emit({ type: 'activity', id: text(block['id']), label: 'Searching the web', detail: query, done: false })
      }
    }
  }
  /** The numbers of one answer grow while it is written. What a later report leaves out stays. */
  #count(id: string, raw: unknown, model?: unknown): void {
    const u = json(raw)
    const now = { ...(this.#answers.get(id) ?? { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 }) }
    for (const key of COUNTED) now[key] = typeof u[key] === 'number' ? u[key] : now[key]
    const { input, output } = totals(now)
    if (input <= 0) return
    this.#model = text(model) || this.#model
    this.#answers.set(id, now)
    this.#used(input + output)
  }
  #used(context: number): void {
    this.#context = context
    this.emit({ type: 'usage', usage: this.#usage()! })
  }
  /** The result counts the whole turn. A turn that was stopped may have none, so its answers are added up. */
  #usage(): TurnUsage | undefined {
    const r = this.#result ?? {}
    const context = this.#context === null ? {} : { context: { used: this.#context, max: contextMax(r, this.#model) } }
    const all = [totals(json(r['usage']))]
    if (all[0]!.input + all[0]!.output <= 0) all.push(...[...this.#answers.values()].map(totals))
    const sum = (key: keyof ReturnType<typeof totals>) => all.reduce((n, t) => n + t[key], 0)
    if (sum('input') + sum('output') <= 0 && this.#context === null) return undefined
    return { inputTokens: sum('input'), cachedTokens: sum('cached'), outputTokens: sum('output'), ...(this.#result ? { turns: number(r['num_turns']) } : {}), ...context }
  }
  #toolResults(content: unknown[]): void {
    for (const block of content.map(json)) {
      const id = text(block['tool_use_id'])
      const query = this.#searches.get(id)
      if (query === undefined) continue
      this.#searches.delete(id)
      this.emit({ type: 'activity', id, label: 'Searched the web', detail: query, done: true })
    }
  }

  /** `thrown` is what ended the SDK's stream, if anything did. */
  outcome(o: { interrupted: boolean; thrown: string; stderr: string }): TurnOutcome {
    const r = this.#result
    const usage = this.#usage()
    const fail = (code: TurnErrorCode, message: string, resetsAt?: string): TurnOutcome => ({ status: 'failed', error: { code, message, ...(resetsAt ? { resetsAt } : {}) }, ...(usage ? { usage } : {}) })
    if (this.refused) return fail(this.refused.code, this.refused.message)
    if (o.interrupted) return { status: 'interrupted', ...(usage ? { usage } : {}) }
    const said = r ? [text(r['result']), ...list(r['errors']).map(text)].join(' ').trim() : ''
    const failed = !r || r['is_error'] === true || r['subtype'] !== 'success'
    if (!failed) return { status: 'done', ...(usage ? { usage } : {}) }
    // The result's text only counts for a failure. The model itself may write about logins.
    const all = `${said} ${o.thrown} ${o.stderr}`
    const status = r?.['api_error_status']
    if (this.#limit || this.#error === 'rate_limit' || status === 429) return fail(this.#needsCredits || this.#limit?.modelOnly ? 'model_limit' : 'limit', said || 'Usage limit reached', this.#limit?.resetsAt ?? undefined)
    if (all.includes('No conversation found with session ID')) return fail('resume_failed', 'The session is gone')
    if (SIGNED_OUT.has(this.#error) || r?.['api_error'] === 'no_credential' || status === 401 || /not logged in|please run \/login|claude auth login/i.test(all)) return fail('signed_out', said || 'Not signed in')
    if (r?.['subtype'] === 'error_max_turns' || r?.['terminal_reason'] === 'max_turns') return fail('max_turns', 'Too many steps')
    return r ? fail('provider', said || this.#error || `Ended with ${text(r['subtype'])}`) : fail('crashed', `${o.thrown} ${o.stderr}`.trim() || 'The CLI ended without a result')
  }
}

const COUNTED = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'] as const
type Counted = Record<(typeof COUNTED)[number], number>

/** Anthropic counts what was read from its cache, and what was put into it, apart from the rest. */
function totals(u: Json) {
  const cached = number(u['cache_read_input_tokens'])
  return { input: number(u['input_tokens']) + number(u['cache_creation_input_tokens']) + cached, cached, output: number(u['output_tokens']) }
}
/** `claude-x[1m]` is the same model with more room. */
function contextMax(result: Json, model: string): number | null {
  const row = Object.entries(json(result['modelUsage'])).find(([name]) => name.replace(/\[.*\]$/, '') === model)?.[1]
  return number(json(row)['contextWindow']) || null
}
