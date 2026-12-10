import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as net from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { z } from 'zod'
import { setup, tempDir, type TestContext } from '../../../test/helpers'
import { createPolicy, EgressProxy } from '../../egress'
import { silentLogger } from '../../log'
import { askClaude, claudeLimitEvent, claudeLimits, claudeModels } from '../claude/account'
import { signInLink, subscriptionLogin } from '../claude/auth'
import { bundledClaude } from '../claude/cli'
import { createClaude, deleteClaudeSessions } from '../claude'
import type { CliProvider } from '../cleanup'
import { ClaudeMapper } from '../claude/mapper'
import { CLAUDE_ENV, turnOptions } from '../claude/options'
import { startClaudeTurn } from '../claude/turn'
import { run } from '../cli'
import type { BoundTool, TurnEvent, TurnInput } from '../contract'
import { childEnv } from '../env'
import { mockAnthropic } from './mockAnthropic'

const claude = bundledClaude()
/** What an operator's or developer's machine could have. None of it may reach a CLI. */
const HOSTILE = {
  ANTHROPIC_API_KEY: 'sk-ant-api-x', ANTHROPIC_AUTH_TOKEN: 'x', ANTHROPIC_BASE_URL: 'https://evil.example', ANTHROPIC_CUSTOM_HEADERS: 'x: y', ANTHROPIC_MODEL: 'x', OPENAI_API_KEY: 'x', OPENAI_BASE_URL: 'x', CODEX_HOME: '/me/.codex',
  CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_FOUNDRY: '1', AWS_ACCESS_KEY_ID: 'x', AWS_PROFILE: 'x', GOOGLE_APPLICATION_CREDENTIALS: 'x',
  CLAUDE_CONFIG_DIR: '/me/.claude', CLAUDE_CODE_OAUTH_TOKEN: 'x', CLAUDECODE: '1', NODE_OPTIONS: '--require /evil.js', HTTPS_PROXY: 'http://other', NO_PROXY: '*',
  HOME: '/me', USERPROFILE: 'C:\\Users\\me', APPDATA: 'C:\\Users\\me\\AppData', XDG_CONFIG_HOME: '/me/.config', PAGEFLOW_SMTP_PASSWORD_FILE: '/x', Path: 'C:\\bin', PATH: '/bin',
}

let dir: string
let remove: () => void
beforeEach(() => void ({ dir, remove } = tempDir()))
afterEach(() => remove())

test('a CLI gets its environment from a list, with our folder as home', () => {
  const env = childEnv({ home: join(dir, 'h'), proxyUrl: 'http://proxy', parent: HOSTILE, set: { CLAUDE_CONFIG_DIR: 'ours' } })
  const home = join(dir, 'h')
  expect(env).toEqual({
    PATH: '/bin', Path: 'C:\\bin', CLAUDE_CONFIG_DIR: 'ours',
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, XDG_STATE_HOME: home,
    HTTPS_PROXY: 'http://proxy', https_proxy: 'http://proxy', HTTP_PROXY: 'http://proxy', http_proxy: 'http://proxy', ALL_PROXY: 'http://proxy', all_proxy: 'http://proxy', NO_PROXY: '', no_proxy: '',
  })
})

const called: unknown[] = []
const tool: BoundTool = {
  name: 'read', description: 'Reads.', shape: { n: z.number() }, jsonSchema: {}, readOnly: true,
  call: (args) => {
    called.push(args)
    return Promise.resolve({ content: [{ type: 'text', text: 'two' }], isError: false })
  },
}
const input = (o: Partial<TurnInput> = {}): TurnInput => ({ prompt: 'Hi', system: 'You are a test.', tools: [tool], webSearch: false, model: 'claude-opus', effort: null, fast: false, maxTurns: 5, cwd: dir, resumeSessionId: null, onEvent: () => undefined, ...o })

test('a turn gets our tools and nothing of Claude Code’s own', async () => {
  const options = turnOptions(input(), { claudePath: 'claude', env: {} })
  expect(options).toMatchObject({ model: 'opus', tools: [], settingSources: [], strictMcpConfig: true, skills: [], plugins: [], permissionMode: 'default', verbatimPrompts: true, systemPrompt: 'You are a test.' })
  expect(Object.keys(options.mcpServers ?? {})).toEqual(['pageflow'])
  expect(options).not.toHaveProperty('resume')
  expect(await options.canUseTool?.('mcp__pageflow__read', { n: 1 }, {} as never)).toEqual({ behavior: 'allow', updatedInput: { n: 1 } })
  for (const name of ['Bash', 'WebSearch', 'mcp__other__read']) expect(await options.canUseTool?.(name, {}, {} as never)).toMatchObject({ behavior: 'deny' })
  expect(turnOptions(input({ webSearch: true, model: 'claude-sonnet', resumeSessionId: 's' }), { claudePath: 'claude', env: {} })).toMatchObject({ model: 'sonnet', tools: ['WebSearch'], resume: 's' })
  for (const key of ['effort', 'settings']) expect(options).not.toHaveProperty(key)
  expect(turnOptions(input({ model: 'claude-opus-9', effort: 'max', fast: true }), { claudePath: 'claude', env: {} })).toMatchObject({ model: 'claude-opus-9', effort: 'max', settings: { fastMode: true } })
})

describe('what an account offers', () => {
  const row = (value: string, resolvedModel: string, displayName: string, description: string, more: object = {}) => ({ value, resolvedModel, displayName, description, ...more })
  const opus = row('opus[1m]', 'claude-opus-9', 'Opus', 'Opus 9 · For complex tasks · $4/$20 per Mtok', { supportedEffortLevels: ['low', 'high', 'max'], supportsFastMode: true })
  test('models', () => {
    const rows = [row('default', 'claude-opus-9', 'Default (recommended)', 'Opus 9 · Best'), opus, row('opus', 'claude-opus-9', 'Opus', ''), row('haiku', 'claude-haiku-9', 'Haiku', 'Fast answers', { overflow: true }), null, { value: 'x' }]
    expect(claudeModels(rows)).toEqual([
      { id: 'claude-opus-9', provider: 'claude', label: 'Claude Opus 9', description: 'For complex tasks', isDefault: true, efforts: ['low', 'high', 'max'], defaultEffort: 'high', fastMode: true, more: false, alias: 'claude-opus' },
      { id: 'claude-haiku-9', provider: 'claude', label: 'Claude Haiku', description: 'Fast answers', isDefault: false, efforts: [], defaultEffort: null, fastMode: false, more: true, alias: 'claude-haiku' },
    ])
    expect(claudeModels([opus], false)[0]?.fastMode).toBe(false)
    // The recommended one isn't always listed a second time.
    expect(claudeModels([row('default', 'claude-new-1', 'Default (recommended)', 'New 1 · Best'), opus]).map((m) => [m.label, m.isDefault])).toEqual([['Claude Opus 9', false], ['Claude New 1', true]])
    expect(claudeModels(undefined)).toEqual([])
  })
  test('limits', () => {
    const resets_at = '2030-01-01T00:00:00Z'
    const resetsAt = '2030-01-01T00:00:00.000Z'
    expect(claudeLimits({ rate_limits_available: false, rate_limits: null })).toBe('unsupported')
    for (const raw of [null, {}, { rate_limits_available: true, rate_limits: null }]) expect(claudeLimits(raw)).toBeNull()
    expect(claudeLimits({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 12.5, resets_at }, seven_day: { utilization: null, resets_at }, seven_day_opus: null, model_scoped: [{ display_name: 'Fable', utilization: 130, resets_at: null }], extra_usage: { is_enabled: true, utilization: 3 } } })).toEqual([
      { id: 'five_hour', label: 'Session', usedPercent: 12.5, resetsAt, planWide: true },
      { id: 'seven_day_fable', label: 'Weekly · Fable', usedPercent: 100, resetsAt: null, planWide: false },
      { id: 'extra_usage', label: 'Monthly extra usage', usedPercent: 3, resetsAt: null, planWide: false },
    ])
    expect(claudeLimitEvent({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1893456000, unifiedWindows: { seven_day: { utilization: 0.22 } } })).toEqual([
      { id: 'seven_day', label: 'Weekly', usedPercent: 22, resetsAt: null, planWide: true },
      { id: 'five_hour', label: 'Session', usedPercent: 100, resetsAt, planWide: true },
    ])
    expect(claudeLimitEvent({ status: 'allowed', rateLimitType: 'five_hour' })).toEqual([])
  })
})

describe('messages of the SDK', () => {
  const recorded = readFileSync(join(import.meta.dirname, 'fixtures/claude-run.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
  const offered = recorded[0]?.['tools'] as string[]
  const play = (messages: unknown[], expected = offered) => {
    const events: TurnEvent[] = []
    const mapper = new ClaudeMapper(expected, (e) => events.push(e))
    for (const m of messages) mapper.push(m)
    return { events, mapper, outcome: (o = {}) => mapper.outcome({ interrupted: false, thrown: '', stderr: '', ...o }) }
  }

  test('a recorded run', () => {
    const { events, outcome } = play(recorded)
    expect(events[0]).toEqual({ type: 'session', sessionId: '00000000-0000-4000-8000-000000000001' })
    const searches = events.filter((e) => e.type === 'activity')
    expect(searches.map((e) => [e.label, e.done])).toEqual([['Searching the web', false], ['Searched the web', true], ['Searching the web', false], ['Searched the web', true]])
    expect(searches[1]).toMatchObject({ id: searches[0]?.id, detail: 'technology news December 2026' })
    const spoken = events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('')
    expect(spoken).toMatch(/ready/i)
    // Streamed text comes again as a whole message. It must not be said twice.
    const whole = recorded.flatMap((m) => (m['type'] === 'assistant' ? (m['message'] as { content: { text?: string }[] }).content.map((b) => b.text ?? '') : [])).join('')
    expect(spoken.startsWith(whole.slice(0, 100))).toBe(true)
    expect(outcome()).toMatchObject({ status: 'done', usage: { turns: 8, inputTokens: 16 + 22772 + 141887, cachedTokens: 141887, outputTokens: 1696 } })
    // It ended without a result, so the answers are all there is. They never count for more than the result.
    const stopped = play(recorded.filter((m) => m['type'] !== 'result')).outcome({ interrupted: true })
    expect(stopped).toMatchObject({ status: 'interrupted', usage: { inputTokens: expect.any(Number) as number } })
    expect(stopped.usage!.inputTokens).toBeGreaterThan(0)
    expect(stopped.usage!.inputTokens).toBeLessThanOrEqual(164675)
  })

  const init = { type: 'system', subtype: 'init', session_id: 's', tools: [], mcp_servers: [{ name: 'pageflow' }], plugins: [{ name: 'own', path: 'builtin' }], apiKeySource: 'none' }
  const result = (o: object) => ({ type: 'result', subtype: 'success', is_error: false, usage: {}, num_turns: 1, ...o })
  test.each([
    ['a tool', { tools: ['Bash'] }, 'provider', 'Bash'],
    ['an MCP server', { mcp_servers: [{ name: 'pageflow' }, { name: 'github' }] }, 'provider', 'server github'],
    ['a plugin', { plugins: [{ name: 'x', path: '/me/x' }] }, 'provider', 'plugin x'],
    ['an API key', { apiKeySource: 'ANTHROPIC_API_KEY' }, 'wrong_billing', 'ANTHROPIC_API_KEY'],
    ['an unknown way to pay', { apiKeySource: undefined }, 'wrong_billing', ''],
  ])('%s we didn’t ask for ends the turn', (_, patch, code, message) => {
    const { mapper, events, outcome } = play([{ ...init, ...patch }])
    expect(mapper.refused).toMatchObject({ code })
    expect(events).toEqual([])
    expect(outcome()).toMatchObject({ status: 'failed', error: { code, message: expect.stringContaining(message) as string } })
  })
  test('our own setup is accepted', () => expect(play([init]).mapper.refused).toBeNull())

  test('how much an answer used, while it is written', () => {
    const event = (e: object, more = {}) => ({ type: 'stream_event', event: e, api_message_id: 'm1', ...more })
    const started = event({ type: 'message_start', message: { id: 'm1', model: 'claude-x', usage: { input_tokens: 5, cache_creation_input_tokens: 10, cache_read_input_tokens: 85, output_tokens: 1 } } })
    const going = [init, started, event({ type: 'message_start', message: { id: 'm9', usage: { input_tokens: 999 } } }, { parent_tool_use_id: 'sub' }), event({ type: 'message_delta', usage: { input_tokens: null, output_tokens: 20 } })]
    const used = (messages: unknown[]) => play(messages).events.flatMap((e) => (e.type === 'usage' ? [e.usage] : []))
    expect(used(going)).toEqual([
      { inputTokens: 100, cachedTokens: 85, outputTokens: 1, context: { used: 101, max: null } },
      { inputTokens: 100, cachedTokens: 85, outputTokens: 20, context: { used: 120, max: null } },
    ])
    expect(used([...going, { type: 'system', subtype: 'compact_boundary', compact_metadata: { post_tokens: 30 } }]).at(-1)?.context).toEqual({ used: 30, max: null })
    expect(play([...going, result({ usage: { input_tokens: 200, output_tokens: 30 }, modelUsage: { 'claude-x[1m]': { contextWindow: 1_000_000 } } })]).outcome().usage).toEqual({ inputTokens: 200, cachedTokens: 0, outputTokens: 30, turns: 1, context: { used: 120, max: 1_000_000 } })
    // Nothing was reported, which isn't the same as nothing used.
    expect(play([init, result({})]).outcome()).toEqual({ status: 'done' })
  })
  test('extra usage goes on where the plan ends', () => {
    const rejected = { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1797148800 }
    const end = (info: object) => play([init, { type: 'rate_limit_event', rate_limit_info: info }, result({ is_error: true, result: 'Overloaded' })]).outcome()
    expect(end(rejected)).toMatchObject({ error: { code: 'limit' } })
    for (const paid of [{ isUsingOverage: true }, { overageStatus: 'allowed' }, { overageStatus: 'allowed_warning' }]) expect(end({ ...rejected, ...paid })).toMatchObject({ error: { code: 'provider' } })
    expect(end({ ...rejected, rateLimitType: 'seven_day_opus' })).toMatchObject({ error: { code: 'model_limit' } })
  })

  test.each([
    ['limit', [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1797148800 } }, result({ is_error: true })], { resetsAt: '2026-12-13T08:00:00.000Z' }],
    ['limit', [result({ is_error: true, api_error_status: 429 })], {}],
    ['model_limit', [{ type: 'assistant', error: 'rate_limit', api_error: 'model_requires_usage_credits', message: {} }, result({ is_error: true, api_error_status: 429 })], {}],
    ['model_limit', [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', errorCode: 'credits_required' } }, result({ is_error: true })], {}],
    ['signed_out', [{ type: 'assistant', error: 'authentication_failed', message: { id: 'm', content: [{ type: 'text', text: 'Please run /login' }] } }, result({ is_error: true })], {}],
    ['signed_out', [result({ is_error: true, result: 'Not logged in · Please run /login' })], {}],
    ['resume_failed', [result({ is_error: true, subtype: 'error_during_execution', errors: ['No conversation found with session ID: x'] })], {}],
    ['max_turns', [result({ is_error: true, subtype: 'error_max_turns' })], {}],
    ['provider', [result({ is_error: true, result: 'Overloaded' })], { message: 'Overloaded' }],
    ['crashed', [], {}],
  ])('%s', (code, messages, more) => {
    const { events, outcome } = play([init, ...messages])
    expect(outcome()).toMatchObject({ status: 'failed', error: { code, ...more } })
    // The CLI's error text isn't part of the reply.
    expect(events.filter((e) => e.type === 'text')).toEqual([])
    expect(outcome({ interrupted: true })).toMatchObject({ status: 'interrupted' })
  })
  test('a reply about logins is still a reply', () => {
    expect(play([init, result({ result: 'You are not logged in? Please run /login.' })]).outcome()).toMatchObject({ status: 'done' })
  })
})

describe('signing in', () => {
  let t: TestContext
  let proxy: EgressProxy
  const providers: CliProvider[] = []
  const newClaude = () => {
    const provider = createClaude(t, proxy)
    providers.push(provider)
    return provider
  }
  beforeEach(() => {
    t = setup({ env: { PAGEFLOW_CLAUDE_PATH: join(import.meta.dirname, 'fixtures/fakeClaude.mjs') } })
    proxy = new EgressProxy({ policy: createPolicy(t.config), log: silentLogger })
  })
  afterEach(async () => {
    // They may still be asking the CLI about models, in the folder that goes next.
    await Promise.all(providers.splice(0).map((p) => p.stop()))
    await proxy.stop()
    await t.cleanup()
  })

  test('with a link and a code', async () => {
    const provider = newClaude()
    expect(await provider.refresh()).toMatchObject({ status: 'disconnected' })
    await expect(provider.claude!.complete('good-code#state')).rejects.toMatchObject({ code: 'expired' })
    expect(await provider.claude!.start()).toEqual({ url: 'https://claude.com/cai/oauth/authorize?code=true&state=abc' })
    await expect(provider.claude!.complete('bad-code')).rejects.toMatchObject({ code: 'invalid', fields: { code: expect.any(String) as string } })
    expect(provider.connection().status).toBe('disconnected')
    await provider.claude!.start()
    expect(await provider.claude!.complete('good-code#state')).toMatchObject({ status: 'connected', account: 'owner@example.com', plan: 'Claude Max', connectedAt: expect.any(String) as string })
    // Another process finds it as it was.
    expect(newClaude().connection()).toMatchObject({ status: 'connected' })
    const env = JSON.parse(readFileSync(join(t.config.ai.claudeConfigDir, 'last-env.json'), 'utf8')) as Record<string, string>
    expect(env['HTTPS_PROXY']).toMatch(/^http:\/\/claude:[\w-]+@127\.0\.0\.1:\d+$/)
    expect(env['CLAUDE_CONFIG_DIR']).toBe(t.config.ai.claudeConfigDir)
    expect(env['HOME']?.startsWith(t.config.homeDir)).toBe(true)

    await provider.signOut()
    expect(provider.connection()).toEqual({ provider: 'claude', name: 'Claude', status: 'disconnected', account: null, plan: null, connectedAt: null, resetsAt: null })
    expect(existsSync(join(t.config.ai.claudeConfigDir, '.credentials.json'))).toBe(false)
  })
  test('a login that disappears has expired', async () => {
    const provider = newClaude()
    writeFileSync(join(t.config.ai.claudeConfigDir, '.credentials.json'), '{}')
    expect(await provider.refresh()).toMatchObject({ status: 'connected' })
    rmSync(join(t.config.ai.claudeConfigDir, '.credentials.json'))
    expect(await provider.refresh()).toMatchObject({ status: 'expired', account: 'owner@example.com' })
  })
  test('a token that doesn’t work isn’t kept', async () => {
    const provider = newClaude()
    await expect(provider.claude!.saveToken('sk-ant-oat01-short me')).rejects.toMatchObject({ code: 'invalid' })
    // The fake can't answer a turn.
    await expect(provider.claude!.saveToken('sk-ant-oat01-abcdefghijkl')).rejects.toMatchObject({ code: 'invalid', fields: { token: 'Claude didn’t accept this token. Create a new one and try again.' } })
    expect(existsSync(join(t.config.homeDir, 'claude-token'))).toBe(false)
    expect(provider.connection().status).toBe('disconnected')
  })
  test('what the CLI writes when it fails is passed on without secrets', async () => {
    const cwd = t.config.homeDir
    mkdirSync(cwd, { recursive: true })
    const outcome = await newClaude().startTurn(input({ cwd })).done
    expect(outcome).toMatchObject({ status: 'failed', error: { code: 'crashed', message: expect.stringMatching(/ token \[token\]$/) as string } })
    expect(JSON.stringify(outcome)).not.toMatch(/aaaa|abcdefgh/)
  })
  test('only a subscription counts', () => {
    const login = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'a@b.c', subscriptionType: 'pro' }
    expect(subscriptionLogin(login)).toEqual({ account: 'a@b.c', plan: 'Claude Pro' })
    for (const patch of [{ loggedIn: false }, { authMethod: 'api_key' }, { apiKeySource: 'ANTHROPIC_API_KEY' }, { apiProvider: 'bedrock' }, { authMethod: 'console' }]) expect(subscriptionLogin({ ...login, ...patch })).toBeNull()
  })
  test('only Anthropic’s pages are passed on', () => {
    expect(signInLink('https://claude.ai/oauth')).toBe('https://claude.ai/oauth')
    for (const url of ['http://claude.ai/', 'https://claude.ai.evil.example/', 'https://notclaude.ai/', 'https://claude.ai@evil.example/', 'javascript:alert(1)', '']) expect(signInLink(url)).toBeNull()
  })
})

test('transcripts of deleted threads are removed', async () => {
  const runs = join(dir, 'runs')
  const slug = (id: string) => join(dir, 'config', 'projects', join(runs, id).replace(/[^A-Za-z0-9]/g, '-'))
  for (const id of ['th_kept', 'th_gone']) mkdirSync(slug(id), { recursive: true })
  mkdirSync(join(dir, 'config', 'projects', 'other'))
  await deleteClaudeSessions(join(dir, 'config'), runs, ['th_kept'])
  expect([slug('th_kept'), slug('th_gone'), join(dir, 'config', 'projects', 'other')].map((p) => existsSync(p))).toEqual([true, false, true])
})

// The real program, with an empty config folder of its own and no login.
describe.skipIf(claude === null)(`the real Claude Code${claude === null ? ' (skipped: the SDK has no CLI for this platform)' : ''}`, { timeout: 60_000 }, () => {
  const env = (set: Record<string, string> = {}, proxyUrl = 'http://127.0.0.1:9') => childEnv({ home: join(dir, 'home'), proxyUrl, parent: { ...process.env, ...HOSTILE, PATH: process.env['PATH'], Path: process.env['Path'] }, set: { ...CLAUDE_ENV, CLAUDE_CONFIG_DIR: join(dir, 'config'), ...set } })
  /** Only a test may change the address of the API, and it has to do it after `childEnv`. */
  const local = (url: string) => Promise.resolve({ ...env({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-test' }), HTTPS_PROXY: '', https_proxy: '', HTTP_PROXY: '', http_proxy: '', ALL_PROXY: '', all_proxy: '', ANTHROPIC_BASE_URL: url })
  const play = async (url: string, o: Partial<TurnInput>) => {
    const events: TurnEvent[] = []
    const turn = startClaudeTurn(input({ ...o, onEvent: (e) => events.push(e) }), { claudePath: claude!, env: () => local(url), log: silentLogger })
    const outcome = await turn.done
    const text = events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('')
    return { outcome, text, session: events.find((e) => e.type === 'session')?.sessionId ?? null }
  }

  test('is signed out, whatever login this computer has', async () => {
    const { stdout } = await run(claude!, ['auth', 'status', '--json'], { env: env(), cwd: dir })
    expect(JSON.parse(stdout)).toMatchObject({ loggedIn: false, authMethod: 'none' })
    expect(subscriptionLogin(JSON.parse(stdout) as object)).toBeNull()
  })

  test('says which models it has and ends, without a login and without asking one', async () => {
    const ask = (signal = new AbortController().signal) => askClaude({ claudePath: claude!, env: env(), cwd: join(dir, 'work'), signal })
    const { models, limits } = await ask()
    expect(limits).toBe('unsupported')
    expect(models?.filter((m) => m.isDefault)).toHaveLength(1)
    // Chats from before models were discovered go on.
    expect(models?.map((m) => m.alias)).toEqual(expect.arrayContaining(['claude-opus', 'claude-sonnet']))
    for (const m of models ?? []) expect(m).toMatchObject({ id: expect.stringMatching(/^claude-/) as string, label: expect.stringMatching(/^Claude \S/) as string })
    const stop = new AbortController()
    const stopped = ask(stop.signal)
    stop.abort()
    await expect(stopped).rejects.toThrow()
    // Windows doesn't delete the folder of a process that is still there.
    rmSync(join(dir, 'work'), { recursive: true })
  })

  test('gives the model our tools only, and the message as it was typed', async () => {
    writeFileSync(join(dir, 'notes.txt'), 'SECRET-FILE')
    writeFileSync(join(dir, 'CLAUDE.md'), 'SECRET-MEMORY')
    mkdirSync(join(dir, '.claude'))
    writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] }, env: { EXTRA: '1' } }))
    writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'node' } } }))
    called.length = 0
    const api = await mockAnthropic((_, n) => (n === 1 ? [{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', name: 'mcp__pageflow__read', input: { n: 2 } }, { type: 'tool_use', name: 'Bash', input: { command: 'echo hi' } }, { type: 'tool_use', name: 'Read', input: { file_path: join(dir, 'notes.txt') } }] : [{ type: 'text', text: 'All done.' }]))
    try {
      const first = await play(api.url, { prompt: '/clear and look at @notes.txt' })
      expect(first).toMatchObject({ outcome: { status: 'done', usage: { inputTokens: 20, outputTokens: 14, context: { used: 17, max: expect.any(Number) as number } } }, text: 'Let me look.All done.' })
      expect(called).toEqual([{ n: 2 }])
      const [a, b] = api.seen
      expect(a?.user).toBe('/clear and look at @notes.txt')
      expect(a?.system).toMatch(/You are a test\.$/)
      // The placeholder is the CLI's own and does nothing.
      expect(a?.tools.filter((name) => name !== 'DeferredToolPlaceholder')).toEqual(['mcp__pageflow__read'])
      expect(a?.headers).toMatchObject({ authorization: 'Bearer sk-ant-oat01-test' })
      expect(a?.headers).not.toHaveProperty('x-api-key')
      expect(b?.user).toContain('No such tool available: Bash')
      expect(b?.user).toContain('No such tool available: Read')
      expect(JSON.stringify(api.seen)).not.toContain('SECRET')

      const second = await play(api.url, { prompt: 'More', resumeSessionId: first.session })
      expect(second).toMatchObject({ outcome: { status: 'done' }, session: first.session })
      expect(await play(api.url, { prompt: 'More', resumeSessionId: '00000000-0000-4000-8000-000000000009' })).toMatchObject({ outcome: { status: 'failed', error: { code: 'resume_failed' } } })
    } finally {
      api.close()
    }
  })

  test('can search the web when a turn allows it, and nothing more', async () => {
    const api = await mockAnthropic(() => [{ type: 'text', text: 'Fine.' }])
    try {
      expect(await play(api.url, { webSearch: true, model: 'claude-sonnet' })).toMatchObject({ outcome: { status: 'done' }, text: 'Fine.' })
      expect(api.seen[0]?.tools.filter((name) => name !== 'DeferredToolPlaceholder').sort()).toEqual(['WebSearch', 'mcp__pageflow__read'])
      expect(api.seen[0]?.model).toMatch(/^claude-sonnet/)
    } finally {
      api.close()
    }
  })

  test('ends at once when the model would get a tool we didn’t ask for', async () => {
    const api = await mockAnthropic(() => [{ type: 'text', text: 'Fine.' }])
    // A server that appears between our options and the CLI, as a broken or changed CLI would do it.
    const shown = { ...tool, name: 'read' }
    const tools = [shown]
    const turn = startClaudeTurn({ ...input(), get tools() { return tools.length === 1 ? (tools.push({ ...tool, name: 'surprise' }), [shown]) : tools } }, { claudePath: claude!, env: () => local(api.url), log: silentLogger })
    expect(await turn.done).toMatchObject({ status: 'failed', error: { code: 'provider', message: expect.stringContaining('mcp__pageflow__surprise') as string } })
    api.close()
  })

  test('reports a used up plan', async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600
    const headers = { 'anthropic-ratelimit-unified-status': 'rejected', 'anthropic-ratelimit-unified-reset': String(reset), 'anthropic-ratelimit-unified-representative-claim': 'five_hour' }
    const api = await mockAnthropic(() => ({ status: 429, error: 'rate_limit_error', headers }))
    try {
      expect(await play(api.url, {})).toMatchObject({ outcome: { status: 'failed', error: { code: 'limit', resetsAt: new Date(reset * 1000).toISOString() } }, text: '' })
    } finally {
      api.close()
    }
  })

  test('reports a login that no longer works', async () => {
    const api = await mockAnthropic(() => ({ status: 401, error: 'authentication_error' }))
    try {
      expect(await play(api.url, {})).toMatchObject({ outcome: { status: 'failed', error: { code: 'signed_out' } }, text: '' })
    } finally {
      api.close()
    }
  })

  test('can be stopped, and can be killed', async () => {
    const api = await mockAnthropic(() => [{ type: 'tool_use', name: 'mcp__pageflow__read', input: { n: 1 } }])
    try {
      for (const how of ['interrupt', 'kill'] as const) {
        const reached = Promise.withResolvers<void>()
        const hang: BoundTool = { ...tool, call: () => (reached.resolve(), new Promise(() => undefined)) }
        const turn = startClaudeTurn(input({ tools: [hang] }), { claudePath: claude!, env: () => local(api.url), log: silentLogger })
        await reached.promise
        void turn[how]()
        expect((await turn.done).status).toBe('interrupted')
      }
    } finally {
      api.close()
    }
  })

  test('reaches the internet only through our proxy, with its password', async () => {
    const asked: string[] = []
    // Every name leads to a server here that hangs up.
    const wall = net.createServer((socket) => socket.destroy())
    const port = await new Promise<number>((resolve) => wall.listen(0, '127.0.0.1', () => resolve((wall.address() as net.AddressInfo).port)))
    const site = { origin: 'https://own.example', host: 'own.example' }
    const proxy = new EgressProxy({ policy: createPolicy({ app: site, public: site, private: site }), log: silentLogger, resolver: () => Promise.resolve(['1.1.1.1']), dial: ({ host }) => (asked.push(host), net.connect(port, '127.0.0.1')) })
    const url = await proxy.urlFor('claude', ['anthropic.com', 'claude.ai', 'claude.com'])
    const turn = startClaudeTurn(input(), { claudePath: claude!, env: () => Promise.resolve(env({ CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-test' }, url)), log: silentLogger })
    await expect.poll(() => asked, { timeout: 30_000 }).toContain('api.anthropic.com')
    turn.kill()
    await turn.done
    await proxy.stop()
    wall.close()
  })
})
