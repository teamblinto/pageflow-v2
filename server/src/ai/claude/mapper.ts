import type { TurnErrorCode, TurnEvent, TurnOutcome, TurnUsage } from '../contract'
import { SERVER } from './options'

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const object = (v: unknown): Json => (isObject(v) ? v : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const string = (v: unknown): string => (typeof v === 'string' ? v : '')
const number = (v: unknown): number => (typeof v === 'number' ? v : 0)

const SIGNED_OUT = new Set(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required'])

/**
 * Turns the Agent SDK's messages into events and decides how a turn ended. The first message
 * says what the model was given. A tool, server or way of paying we didn't ask for ends the
 * turn before the model can use it. Ported from bitz and tested with a recorded run.
 */
export class ClaudeMapper {
  /** Set when the turn must be ended at once. */
  refused: { code: TurnErrorCode; message: string } | null = null
  #result: Json | null = null
  #limit: { resetsAt: number | null } | null = null
  #error = ''
  #messageId = ''
  readonly #streamed = new Set<string>()
  readonly #searches = new Map<string, string>()

  constructor(
    private readonly expected: readonly string[],
    private readonly emit: (e: TurnEvent) => void,
  ) {}

  get finished(): boolean {
    return this.#result !== null
  }

  push(raw: unknown): void {
    const m = object(raw)
    if (m['parent_tool_use_id']) return
    if (m['type'] === 'system' && m['subtype'] === 'init') this.#init(m)
    else if (m['type'] === 'stream_event') this.#stream(object(m['event']), string(m['api_message_id']))
    else if (m['type'] === 'assistant') this.#assistant(m)
    else if (m['type'] === 'user') this.#toolResults(list(object(m['message'])['content']))
    else if (m['type'] === 'result') this.#result = m
    else if (m['type'] === 'rate_limit_event') {
      const info = object(m['rate_limit_info'])
      if (info['status'] === 'rejected') this.#limit = { resetsAt: typeof info['resetsAt'] === 'number' ? info['resetsAt'] : null }
    }
  }

  #init(m: Json): void {
    const tools = list(m['tools']).map(string).filter((t) => !this.expected.includes(t))
    const servers = list(m['mcp_servers']).map((s) => string(object(s)['name'])).filter((s) => s !== SERVER)
    // The CLI has a few of its own, which add no tools.
    const plugins = list(m['plugins']).map(object).filter((p) => p['path'] !== 'builtin').map((p) => string(p['name']))
    const extra = [...tools, ...servers.map((s) => `server ${s}`), ...plugins.map((p) => `plugin ${p}`)]
    const payment = string(m['apiKeySource'])
    if (extra.length) this.refused = { code: 'provider', message: `The CLI offered the model something unexpected: ${extra.join(', ')}` }
    else if (payment !== 'none') this.refused = { code: 'wrong_billing', message: `The CLI would pay with “${payment}”` }
    else this.emit({ type: 'session', sessionId: string(m['session_id']) })
  }
  #stream(e: Json, apiId: string): void {
    this.#messageId = apiId || string(object(e['message'])['id']) || this.#messageId
    const delta = object(e['delta'])
    const text = delta['type'] === 'text_delta' ? string(delta['text']) : ''
    if (text) this.#streamed.add(this.#messageId)
    // Without text it still says that the model is busy, for example thinking.
    this.emit({ type: 'text', messageId: this.#messageId, text })
  }
  #assistant(m: Json): void {
    // The CLI writes its own errors as if the model had said them.
    if (m['error']) return void (this.#error = string(m['error']))
    const message = object(m['message'])
    const id = string(message['id'])
    for (const block of list(message['content']).map(object)) {
      if (block['type'] === 'text' && !this.#streamed.has(id)) this.emit({ type: 'text', messageId: id, text: string(block['text']) })
      if (block['type'] === 'tool_use' && block['name'] === 'WebSearch') {
        const query = string(object(block['input'])['query'])
        this.#searches.set(string(block['id']), query)
        this.emit({ type: 'activity', id: string(block['id']), label: 'Searching the web', detail: query, done: false })
      }
    }
  }
  #toolResults(content: unknown[]): void {
    for (const block of content.map(object)) {
      const id = string(block['tool_use_id'])
      const query = this.#searches.get(id)
      if (query === undefined) continue
      this.#searches.delete(id)
      this.emit({ type: 'activity', id, label: 'Searched the web', detail: query, done: true })
    }
  }

  /** `thrown` is what ended the SDK's stream, if anything did. */
  outcome(o: { interrupted: boolean; thrown: string; stderr: string }): TurnOutcome {
    const r = this.#result
    const usage = r && usageOf(r)
    const fail = (code: TurnErrorCode, message: string, resetsAt?: string): TurnOutcome => ({ status: 'failed', error: { code, message, ...(resetsAt ? { resetsAt } : {}) }, ...(usage ? { usage } : {}) })
    if (this.refused) return fail(this.refused.code, this.refused.message)
    if (o.interrupted) return { status: 'interrupted', ...(usage ? { usage } : {}) }
    const said = r ? [string(r['result']), ...list(r['errors']).map(string)].join(' ').trim() : ''
    const failed = !r || r['is_error'] === true || r['subtype'] !== 'success'
    if (!failed) return { status: 'done', ...(usage ? { usage } : {}) }
    // The result's text only counts for a failure. The model itself may write about logins.
    const all = `${said} ${o.thrown} ${o.stderr}`
    const status = r?.['api_error_status']
    if (this.#limit || this.#error === 'rate_limit' || status === 429) return fail('limit', said || 'Usage limit reached', this.#limit?.resetsAt ? new Date(this.#limit.resetsAt * 1000).toISOString() : undefined)
    if (all.includes('No conversation found with session ID')) return fail('resume_failed', 'The session is gone')
    if (SIGNED_OUT.has(this.#error) || r?.['api_error'] === 'no_credential' || status === 401 || /not logged in|please run \/login|claude auth login/i.test(all)) return fail('signed_out', said || 'Not signed in')
    if (r?.['subtype'] === 'error_max_turns' || r?.['terminal_reason'] === 'max_turns') return fail('max_turns', 'Too many steps')
    return r ? fail('provider', said || this.#error || `Ended with ${string(r['subtype'])}`) : fail('crashed', `${o.thrown} ${o.stderr}`.trim() || 'The CLI ended without a result')
  }
}

function usageOf(r: Json): TurnUsage {
  const u = object(r['usage'])
  return { inputTokens: number(u['input_tokens']) + number(u['cache_creation_input_tokens']) + number(u['cache_read_input_tokens']), outputTokens: number(u['output_tokens']), turns: number(r['num_turns']) }
}
