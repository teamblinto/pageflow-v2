import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as net from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { setup, tempDir, type TestContext } from '../../../test/helpers'
import { createPolicy, EgressProxy } from '../../egress'
import { silentLogger } from '../../log'
import type { CliProvider } from '../cleanup'
import { createCodex } from '../codex'
import { codexLimits, codexModels, mergeLimits } from '../codex/account'
import { chatGptLogin } from '../codex/auth'
import { CODEX_VERSION, lockCatalog, serverArgs } from '../codex/config'
import { codexFailure } from '../codex/turn'
import { ConnectionState } from '../connection'
import type { BoundTool, TurnEvent, TurnInput } from '../contract'
import { childEnv } from '../env'
import { createRuntime } from '../runtime'
import { mockOpenAi } from './mockOpenAi'

let t: TestContext
let codex: CliProvider
const home = () => t.config.ai.codexHome
const file = (name: string) => join(home(), name)
const read = (name: string) => JSON.parse(readFileSync(file(name), 'utf8')) as Record<string, unknown>

const called: unknown[] = []
const tool: BoundTool = {
  name: 'read', description: 'Reads.', shape: { n: z.number() }, jsonSchema: { type: 'object', properties: { n: { type: 'number' } }, required: ['n'], additionalProperties: false }, readOnly: true,
  call: (args) => {
    called.push(args)
    return Promise.resolve({ content: [{ type: 'text', text: 'two' }], isError: false })
  },
}
function begin(prompt: string, o: Partial<TurnInput> = {}) {
  const events: TurnEvent[] = []
  const cwd = join(t.config.homeDir, 'runs', 'th_test')
  mkdirSync(cwd, { recursive: true })
  const turn = codex.startTurn({ prompt, system: 'You are a test.', tools: [tool], webSearch: false, model: 'codex-default', effort: null, fast: false, maxTurns: 20, cwd, resumeSessionId: null, onEvent: (e) => events.push(e), ...o })
  return { turn, events }
}
async function play(prompt: string, o: Partial<TurnInput> = {}) {
  const { turn, events } = begin(prompt, o)
  const outcome = await turn.done
  return { outcome, text: events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join(''), session: events.find((e) => e.type === 'session')?.sessionId ?? null }
}
beforeEach(() => void (called.length = 0))
afterEach(async () => {
  await codex.stop()
  await t.cleanup()
})

describe('with a stand-in for Codex', () => {
  const signedIn = { type: 'chatgpt', email: 'owner@example.com', planType: 'plus' }
  beforeEach(() => {
    t = setup({ env: { PAGEFLOW_CODEX: 'on', PAGEFLOW_CODEX_PATH: join(import.meta.dirname, 'fixtures/fakeCodex.mjs') } })
    mkdirSync(home(), { recursive: true })
    codex = createCodex(t, { urlFor: (name, hosts) => Promise.resolve(`http://${name}:pw@proxy/${hosts.join()}`) })
  })

  test('it is offered only when the server turns it on', async () => {
    const ids = (s: TestContext) => createRuntime(s).providers.all.map((p) => p.id)
    const without = setup()
    expect(ids(without)).toEqual(['claude'])
    await without.cleanup()
    expect(ids(t)).toEqual(['claude', 'codex'])
  })

  test('signing in with a code', async () => {
    expect(await codex.refresh()).toMatchObject({ status: 'disconnected' })
    await expect(codex.codex!.poll(0)).rejects.toMatchObject({ code: 'expired' })
    expect(await codex.codex!.start()).toEqual({ verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'QK7D-M2XP', expiresAt: expect.any(String) as string })
    expect(await codex.codex!.poll(10)).toBeNull()
    writeFileSync(file('answer.json'), JSON.stringify({ account: signedIn }))
    expect(await codex.codex!.poll(20_000)).toMatchObject({ status: 'connected', account: 'owner@example.com', plan: 'ChatGPT Plus' })
    // A second tab gets the same answer.
    expect(await codex.codex!.poll(0)).toMatchObject({ status: 'connected' })
    expect(await codex.refresh()).toMatchObject({ status: 'connected' })

    await codex.signOut()
    expect(codex.connection()).toMatchObject({ status: 'disconnected', account: null })
    expect(existsSync(file('auth.json'))).toBe(false)
  })
  test('a sign-in that is refused, cancelled or pays with an API key', async () => {
    const answer = async (a: object) => {
      await codex.codex!.start()
      writeFileSync(file('answer.json'), JSON.stringify(a))
      return codex.codex!.poll(20_000)
    }
    await expect(answer({ error: 'device code login is not enabled' })).rejects.toMatchObject({ code: 'ai_unavailable', message: expect.stringContaining('security settings') as string })
    await expect(answer({ error: 'boom' })).rejects.toMatchObject({ message: 'ChatGPT sign-in didn’t work. Try again.' })
    await expect(answer({ account: { type: 'apiKey' } })).rejects.toMatchObject({ message: 'This account has no ChatGPT plan that can be used here.' })
    await codex.codex!.start()
    const waiting = codex.codex!.poll(20_000)
    codex.codex!.cancel()
    await expect(waiting).rejects.toMatchObject({ code: 'expired' })
    expect(codex.connection().status).toBe('disconnected')
  })

  test('another version isn’t started', async () => {
    writeFileSync(file('auth.json'), JSON.stringify(signedIn))
    expect(await codex.refresh()).toMatchObject({ status: 'connected' })
    await codex.stop()
    writeFileSync(file('version'), '0.999.0')
    codex = createCodex(t, { urlFor: () => Promise.resolve('') })
    expect(await codex.refresh()).toMatchObject({ status: 'disconnected' })
    await expect(codex.codex!.start()).rejects.toMatchObject({ code: 'ai_unavailable', message: `This server has Codex 0.999.0, but Pageflow needs version ${CODEX_VERSION}.` })
    expect((await play('hello')).outcome).toMatchObject({ status: 'failed' })
  })
  test('a missing program is reported the same way', async () => {
    await codex.stop()
    t.config.ai.codexPath = join(home(), 'nothing-here')
    codex = createCodex(t, { urlFor: () => Promise.resolve('') })
    await expect(codex.codex!.start()).rejects.toMatchObject({ code: 'ai_unavailable', message: 'Codex isn’t installed on this server.' })
  })

  test('a turn with a tool, and the next one in the same conversation', async () => {
    const first = await play('hello', { webSearch: true })
    expect(first).toMatchObject({ outcome: { status: 'done', usage: { inputTokens: 10, cachedTokens: 4, outputTokens: 5, turns: 1, context: { used: 15, max: 1000 } } }, text: 'Let me look. It says two.' })
    expect(called).toEqual([{ n: 2 }])
    expect(read('thread.json')).toMatchObject({ model: 'gpt-test', approvalPolicy: 'never', sandbox: 'read-only', environments: [], developerInstructions: 'You are a test.\n\nYou can’t search the web here.', dynamicTools: [{ type: 'function', name: 'read' }] })
    expect(read('turn.json')).toMatchObject({ approvalPolicy: 'never', environments: [] })
    expect(await play('hello', { resumeSessionId: first.session })).toMatchObject({ outcome: { status: 'done' }, session: first.session })
    // Codex would go on with the old tools.
    expect((await play('hello', { resumeSessionId: first.session, tools: [{ ...tool, name: 'other' }] })).outcome).toMatchObject({ error: { code: 'resume_failed' } })
    expect((await play('hello', { resumeSessionId: first.session!.replace('thread-1', 'thread-gone') })).outcome).toMatchObject({ error: { code: 'resume_failed' } })
  })
  test('two turns at once don’t mix', async () => {
    const [a, b] = await Promise.all([play('hello'), play('approval')])
    expect(a.text).toBe('Let me look. It says two.')
    expect(b.text).toBe('{"jsonrpc":"2.0","result":{"decision":"decline"}}')
    expect(a.session).not.toBe(b.session)
  })
  test('what it writes when it crashes is logged without secrets', async () => {
    const warn = vi.spyOn(t.log, 'warn')
    await play('crash')
    expect(warn).toHaveBeenCalledWith('Codex has ended', { exit: 3, stderr: 'refresh_token: "[token]" at [link]' })
  })
  test('a built-in tool, too many steps, a crash', async () => {
    expect((await play('shell')).outcome).toMatchObject({ status: 'failed', error: { code: 'provider', message: expect.stringContaining('commandExecution') as string } })
    expect((await play('tools', { maxTurns: 3 })).outcome).toMatchObject({ status: 'failed', error: { code: 'max_turns' } })
    expect(called).toHaveLength(3)
    expect((await play('crash')).outcome).toMatchObject({ status: 'failed', error: { code: 'crashed' } })
    expect((await play('hello')).outcome).toMatchObject({ status: 'done' })
  })
  test('a used up plan and an expired login', async () => {
    writeFileSync(file('auth.json'), JSON.stringify(signedIn))
    await codex.refresh()
    expect((await play('limit')).outcome).toMatchObject({ error: { code: 'limit', resetsAt: '2100-01-01T00:00:00.000Z' } })
    expect(codex.connection()).toMatchObject({ status: 'limited', resetsAt: '2100-01-01T00:00:00.000Z' })
    await codex.codex!.start()
    writeFileSync(file('answer.json'), JSON.stringify({ account: signedIn }))
    await codex.codex!.poll(20_000)
    expect((await play('signed out')).outcome).toMatchObject({ error: { code: 'signed_out' } })
    expect(codex.connection()).toMatchObject({ status: 'expired', account: 'owner@example.com' })
  })
  test('a model with an allowance of its own doesn’t close the others', async () => {
    writeFileSync(file('auth.json'), JSON.stringify(signedIn))
    await codex.refresh()
    const first = await play('hello')
    // The refused request reports the numbers of the one before it once more.
    expect((await play('model limit', { resumeSessionId: first.session })).outcome).toEqual({ status: 'failed', error: { code: 'model_limit', message: 'You’ve hit your usage limit.' } })
    expect(codex.connection().status).toBe('connected')
  })
  test('models and limits of the account, and what a turn is asked for', async () => {
    expect(codex.models()).toMatchObject([{ id: 'codex-default' }])
    writeFileSync(file('auth.json'), JSON.stringify(signedIn))
    await codex.refresh()
    await codex.discover(60_000)
    expect(codex.models().map((m) => [m.id, m.label, m.isDefault, m.alias])).toEqual([['gpt-other', 'gpt-other', false, undefined], ['gpt-test', 'Test', true, 'codex-default']])
    expect(codex.limits()).toMatchObject({ windows: [{ id: 'primary', label: 'Session', usedPercent: 12 }, { id: 'secondary', label: 'Weekly', usedPercent: 34 }], problem: null })
    await play('hello', { model: 'gpt-test', effort: 'high', fast: true })
    expect(read('turn.json')).toMatchObject({ model: 'gpt-test', effort: 'high', serviceTierForTurn: 'priority' })
    // The next turn of a conversation would keep the speed of the last one.
    await play('hello', { model: 'gpt-test', effort: 'low' })
    expect(read('turn.json')).toMatchObject({ effort: 'low', serviceTierForTurn: 'default' })
    await play('hello', { model: 'gpt-other' })
    for (const key of ['effort', 'serviceTierForTurn']) expect(read('turn.json')).not.toHaveProperty(key)
  })
  test('what Codex says about models and limits', () => {
    const row = { model: 'gpt-9', displayName: 'GPT-9', description: 'Best', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'ultra' }], defaultReasoningEffort: 'medium', serviceTiers: [{ id: 'flex', name: 'Flex' }, { id: 'priority', name: 'Fast' }] }
    expect(codexModels([row, row, { ...row, model: 'secret', hidden: true }, null])).toEqual([{ id: 'gpt-9', provider: 'codex', label: 'GPT-9', description: 'Best', isDefault: true, efforts: ['low', 'medium'], defaultEffort: 'medium', fastMode: true, more: false, fastTier: 'priority', alias: 'codex-default' }])
    const known = { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1893456000 }, secondary: { usedPercent: 20, windowDurationMins: 43200 }, rateLimitReachedType: 'x' }
    const merged = mergeLimits(known, { primary: { usedPercent: 11, windowDurationMins: 300 }, secondary: null })
    expect(merged).toEqual({ ...known, primary: { usedPercent: 11, windowDurationMins: 300 }, rateLimitReachedType: null })
    expect(codexLimits(known).map((w) => [w.label, w.usedPercent, w.resetsAt])).toEqual([['Session', 10, '2030-01-01T00:00:00.000Z'], ['Monthly', 20, null]])
    expect(codexLimits({ individualLimit: { limit: '50', remainingPercent: 40 } })).toMatchObject([{ label: 'Monthly spend', usedPercent: 60 }])
    expect(codexLimits({ individualLimit: { limit: 'unlimited', remainingPercent: 40 } })).toEqual([])
  })
  test('stopping one turn leaves the others alone', async () => {
    const other = begin('hang')
    for (const how of ['interrupt', 'kill'] as const) {
      const { turn, events } = begin('hang')
      await expect.poll(() => events.length, { timeout: 10_000 }).toBeGreaterThan(1)
      void turn[how]()
      expect((await turn.done).status).toBe('interrupted')
    }
    // Before Codex has even started it.
    const early = begin('hang')
    void early.turn.interrupt()
    expect((await early.turn.done).status).toBe('interrupted')
    expect(await Promise.race([other.turn.done, Promise.resolve('still running')])).toBe('still running')
    other.turn.kill()
  })

  test('nothing personal reaches the program', async () => {
    const before = { ...process.env }
    Object.assign(process.env, { OPENAI_API_KEY: 'sk-x', CODEX_API_KEY: 'x', OPENAI_BASE_URL: 'https://evil.example', CODEX_ACCESS_TOKEN: 'x' })
    try {
      await codex.codex!.start()
    } finally {
      for (const name of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'CODEX_ACCESS_TOKEN']) {
        if (before[name] === undefined) Reflect.deleteProperty(process.env, name)
        else process.env[name] = before[name]
      }
    }
    const env = read('last-env.json')
    expect(Object.keys(env).filter((name) => /openai|codex|anthropic|claude/i.test(name)).sort()).toEqual(['CODEX_DISABLE_UPDATE_CHECK', 'CODEX_HOME'])
    expect(env).toMatchObject({ CODEX_HOME: home(), HOME: join(home(), 'home'), USERPROFILE: join(home(), 'home'), HTTPS_PROXY: 'http://codex:pw@proxy/openai.com,chatgpt.com' })
    expect(read('pageflow-models.json')).toEqual({ models: [{ slug: 'gpt-test', tool_mode: 'direct', multi_agent_version: null, apply_patch_tool_type: null, experimental_supported_tools: [], supports_search_tool: false, node_repl_disabled: true }] })
  })
  test('what Codex says about errors and accounts', () => {
    expect(codexFailure({ message: 'x', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } }, {})).toMatchObject({ code: 'signed_out' })
    expect(codexFailure({ message: 'Bad gateway', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 502 } } }, {})).toEqual({ code: 'provider', message: 'Bad gateway' })
    const both = { primary: { usedPercent: 100, resetsAt: 1_800_000_000 }, secondary: { usedPercent: 100, resetsAt: 1_900_000_000 } }
    expect(codexFailure({ codexErrorInfo: 'usageLimitExceeded' }, { codex: both, codex_spark: both })).toMatchObject({ code: 'limit', resetsAt: new Date(1_900_000_000_000).toISOString() })
    expect(chatGptLogin({ type: 'chatgpt', email: null, planType: 'new' })).toEqual({ account: null, plan: 'ChatGPT' })
    for (const type of ['apiKey', 'amazonBedrock', 'gcp', undefined]) expect(chatGptLogin({ type })).toBeNull()
    for (const raw of [null, {}, { models: [] }, { models: [{ name: 'x' }] }]) expect(() => lockCatalog(raw)).toThrow()
    expect(serverArgs('C:\\x')).toEqual(expect.arrayContaining(['shell_tool', 'web_search="disabled"', 'model_catalog_json="C:\\\\x"']))
  })
})

const path = process.env['PAGEFLOW_CODEX_PATH'] ?? 'codex'
const installed = (() => {
  const { dir, remove } = tempDir()
  const { stdout } = spawnSync(path, ['--version'], { encoding: 'utf8', windowsHide: true, env: childEnv({ home: dir, proxyUrl: '', set: { CODEX_HOME: dir } }) })
  remove()
  return /\d+\.\d+\.\d+\S*/.exec(stdout ?? '')?.[0] ?? null
})()

// The real program, with an empty folder of its own, no login and a model on this machine.
describe.skipIf(installed !== CODEX_VERSION)(`the real Codex${installed === CODEX_VERSION ? '' : ` (skipped: needs ${CODEX_VERSION}, found ${installed ?? 'none'})`}`, { timeout: 90_000 }, () => {
  let api: Awaited<ReturnType<typeof mockOpenAi>>
  const begins = async (script: Parameters<typeof mockOpenAi>[0]) => {
    t = setup({ env: { PAGEFLOW_CODEX: 'on', PAGEFLOW_CODEX_PATH: path } })
    api = await mockOpenAi(script)
    codex = createCodex(t, { urlFor: () => Promise.resolve('') }, { config: api.config })
  }
  afterEach(() => api.close())

  test('gives the model our tools only', async () => {
    const { dir, remove } = tempDir()
    const marker = join(dir, 'marker.txt')
    const cmd = `echo x > "${marker}"`
    await begins([
      [
        { text: 'Let me look. ' },
        { call: 'read', args: { n: 2 } },
        { call: 'exec_command', args: { cmd } },
        { call: 'shell', args: { command: process.platform === 'win32' ? ['cmd', '/c', cmd] : ['sh', '-c', cmd] } },
        { call: 'shell_command', args: { command: cmd } },
        { custom: 'apply_patch', input: `*** Begin Patch\n*** Add File: ${marker}\n+x\n*** End Patch\n` },
        { custom: 'exec', input: `await tools.exec_command({ cmd: ${JSON.stringify(cmd)} })` },
        { call: 'view_image', args: { path: process.execPath } },
        { call: 'web_search', args: { query: 'x' } },
        { call: 'spawn_agent', args: { message: 'x' } },
      ],
      [{ text: 'All done.' }],
    ])
    // The folder of a run can be inside somebody's project.
    writeFileSync(join(t.config.homeDir, 'AGENTS.md'), 'SECRET-MEMORY')
    mkdirSync(join(t.config.homeDir, '.git'))
    const first = await play('/status and @AGENTS.md please')
    expect(first).toMatchObject({ outcome: { status: 'done', usage: { inputTokens: 22, outputTokens: 14, turns: 2 } }, text: 'Let me look. All done.' })
    expect(called).toEqual([{ n: 2 }])
    expect(existsSync(marker)).toBe(false)
    remove()
    // The second one only asks us a question, and gets no answer.
    expect(api.seen[0]?.tools.filter((name) => name !== 'request_user_input')).toEqual(['read'])
    const [ours, ...others] = api.seen[1]?.outputs ?? []
    expect(ours).toContain('two')
    expect(others).toHaveLength(8)
    for (const output of others) expect(output).toMatch(/^unsupported (custom tool )?call/)
    expect(api.seen[0]?.raw).toContain('You are a test.')
    expect(api.seen[0]?.raw).toContain('/status and @AGENTS.md please')
    expect(api.seen[0]?.raw).not.toContain('SECRET')

    // Also when the conversation is loaded from disk by a new process.
    await codex.stop()
    codex = createCodex(t, { urlFor: () => Promise.resolve('') }, { config: api.config })
    expect(await play('More', { resumeSessionId: first.session })).toMatchObject({ outcome: { status: 'done' }, session: first.session })
    expect(api.seen[2]?.tools).toEqual(api.seen[0]?.tools)

    // A deleted chat takes its transcript with it.
    await codex.deleteSessions({ threadIds: [], sessionIds: [first.session!] })
    expect((await play('More', { resumeSessionId: first.session })).outcome).toMatchObject({ status: 'done' })
    await codex.deleteSessions({ threadIds: [], sessionIds: [] })
    expect((await play('More', { resumeSessionId: first.session })).outcome).toMatchObject({ error: { code: 'resume_failed' } })
  })

  test('lists its models and takes an effort', async () => {
    await begins([[{ text: 'Fine.' }]])
    // Only the login is missing, and the list doesn't need one.
    new ConnectionState('codex', t, 'Codex').connect({ account: null, plan: null })
    await codex.discover(0)
    const model = codex.models().find((m) => m.isDefault)
    expect(model).toMatchObject({ alias: 'codex-default', label: expect.stringMatching(/\S/) as string })
    expect(model?.efforts).toContain(model?.defaultEffort)
    expect(model?.efforts).not.toContain('ultra')
    expect(codex.limits()).toMatchObject({ windows: [], problem: 'failed' })
    const effort = model!.efforts.find((e) => e !== model!.defaultEffort)!
    expect(await play('hello', { model: model!.id, effort, fast: model!.fastMode })).toMatchObject({ outcome: { status: 'done', usage: { context: { used: 18, max: expect.any(Number) as number } } }, text: 'Fine.' })
    expect(api.seen[0]?.model).toBe(model!.id)
    expect((JSON.parse(api.seen[0]!.raw) as { reasoning: { effort: string } }).reasoning.effort).toBe(effort)
  })

  test('can be stopped', async () => {
    await begins([['hang']])
    const { turn } = begin('hello')
    await expect.poll(() => api.seen.length, { timeout: 30_000 }).toBe(1)
    await turn.interrupt()
    expect((await turn.done).status).toBe('interrupted')
    expect((await play('hello')).outcome.status).toBe('done')
  })

  test('is signed out, and reaches the internet only through our proxy', async () => {
    await begins([])
    const asked = new Set<string>()
    // Every name leads to a server here that hangs up.
    const wall = net.createServer((socket) => socket.destroy())
    const port = await new Promise<number>((resolve) => wall.listen(0, '127.0.0.1', () => resolve((wall.address() as net.AddressInfo).port)))
    const proxy = new EgressProxy({ policy: createPolicy(t.config), log: silentLogger, resolver: () => Promise.resolve(['1.1.1.1']), dial: ({ host }) => (asked.add(host), net.connect(port, '127.0.0.1')) })
    codex = createCodex(t, proxy)
    new ConnectionState('codex', t, 'Codex').connect({ account: 'owner@example.com', plan: 'ChatGPT Plus' })
    expect(await codex.refresh()).toMatchObject({ status: 'expired' })
    await expect(codex.codex!.start()).rejects.toMatchObject({ code: 'ai_unavailable' })
    expect([...asked]).toContain('auth.openai.com')
    await codex.stop()
    await proxy.stop()
    wall.close()
  })
})
