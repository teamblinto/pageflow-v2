// The parts of `codex` we use. The text of a message decides how a turn goes.
/* global process, console, setInterval, clearInterval, setImmediate */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const home = process.env.CODEX_HOME
const at = (name) => join(home, name)
const [command, sub] = process.argv.slice(2)
writeFileSync(at('last-env.json'), JSON.stringify(process.env))

if (command === '--version') console.log(`codex-cli ${existsSync(at('version')) ? readFileSync(at('version'), 'utf8') : '0.175.0'}`)
else if (command === 'debug' && sub === 'models') console.log(JSON.stringify({ models: [{ slug: 'gpt-test', tool_mode: 'code_mode_only', multi_agent_version: 'v2', apply_patch_tool_type: 'freeform' }] }))
else if (command === 'app-server') serve()
else process.exitCode = 2

function serve() {
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
  const notify = (method, params) => send({ method, params })
  const answers = new Map()
  let ids = 0
  const ask = (method, params) => new Promise((resolve) => {
    send({ id: `s${++ids}`, method, params })
    answers.set(`s${ids}`, resolve)
  })
  let threads = 0
  const totals = {}

  async function turn(threadId, turnId, text) {
    const say = (words) => {
      const id = `item_${++ids}`
      notify('item/started', { threadId, item: { type: 'agentMessage', id } })
      for (const delta of words.split(/(?<= )/)) notify('item/agentMessage/delta', { threadId, itemId: id, delta })
      notify('item/completed', { threadId, item: { type: 'agentMessage', id, text: words } })
    }
    const end = (status, error = null) => notify('turn/completed', { threadId, turn: { id: turnId, status, error } })
    notify('turn/started', { threadId, turn: { id: turnId } })
    notify('thread/tokenUsage/updated', { threadId, turnId: 'an-old-turn', tokenUsage: { last: { inputTokens: 500, outputTokens: 5 } } })
    if (text !== 'model limit') totals[threadId] = (totals[threadId] ?? 0) + 15
    notify('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { total: { totalTokens: totals[threadId] }, last: { totalTokens: 15, inputTokens: 10, cachedInputTokens: 4, outputTokens: 5 }, modelContextWindow: 1000 } })
    if (text === 'hang') return
    if (text === 'crash') return process.stderr.write('refresh_token: "rt_abcdefghijklmnopqrst" at https://auth.test/x', () => process.exit(3))
    if (text === 'shell') return notify('item/started', { threadId, item: { type: 'commandExecution', id: 'x' } })
    if (text === 'limit') {
      notify('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 100, resetsAt: 4102444800 }, secondary: { usedPercent: 20, resetsAt: 4202444800 }, rateLimitReachedType: 'rate_limit_reached' } })
      return end('failed', { message: 'You’ve hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' })
    }
    if (text === 'model limit') {
      notify('account/rateLimits/updated', { rateLimits: { limitId: 'codex_spark', primary: { usedPercent: 100, resetsAt: 4102444800 } } })
      return end('failed', { message: 'You’ve hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' })
    }
    if (text === 'signed out') return end('failed', { message: 'Your session has ended.', codexErrorInfo: 'unauthorized' })
    if (text === 'approval') return say(JSON.stringify(await ask('item/commandExecution/requestApproval', { threadId }))), end('completed')
    if (text === 'tools') for (;;) await ask('item/tool/call', { threadId, turnId, callId: `c${ids}`, namespace: null, tool: 'read', arguments: { n: 1 } })
    say('Let me look. ')
    const { result } = await ask('item/tool/call', { threadId, turnId, callId: 'c', namespace: null, tool: 'read', arguments: { n: 2 } })
    say(`It says ${result.contentItems[0].text}.`)
    end('completed')
  }

  const methods = {
    initialize: () => ({ userAgent: 'fake' }),
    'account/read': () => ({ account: existsSync(at('auth.json')) ? JSON.parse(readFileSync(at('auth.json'), 'utf8')) : null }),
    'account/login/start': () => {
      const timer = setInterval(() => {
        if (!existsSync(at('answer.json'))) return
        clearInterval(timer)
        const { error, account } = JSON.parse(readFileSync(at('answer.json'), 'utf8'))
        rmSync(at('answer.json'))
        if (account) writeFileSync(at('auth.json'), JSON.stringify(account))
        notify('account/login/completed', { loginId: 'login', success: !error, error: error ?? null })
      }, 10)
      return { type: 'chatgptDeviceCode', loginId: 'login', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'QK7D-M2XP' }
    },
    'account/login/cancel': () => ({}),
    'account/logout': () => (rmSync(at('auth.json'), { force: true }), {}),
    'model/list': (p) =>
      p.cursor === 'more'
        ? { data: [{ model: 'gpt-test', displayName: 'Test', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }], defaultReasoningEffort: 'low', serviceTiers: [{ id: 'priority', name: 'Fast' }] }], nextCursor: null }
        : { data: [{ model: 'gpt-other', isDefault: false }], nextCursor: 'more' },
    'account/rateLimits/read': () => ({ rateLimits: {}, rateLimitsByLimitId: { codex: { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 4102444800 }, secondary: { usedPercent: 34, windowDurationMins: 10080, resetsAt: 4202444800 } } } }),
    'thread/start': (p) => (writeFileSync(at('thread.json'), JSON.stringify(p)), { thread: { id: `thread-${++threads}` } }),
    'thread/resume': (p) => {
      if (p.threadId === 'thread-gone') throw new Error('no rollout found')
      return { thread: { id: p.threadId } }
    },
    'turn/start': (p) => {
      const id = `turn-${++ids}`
      writeFileSync(at('turn.json'), JSON.stringify(p))
      setImmediate(() => void turn(p.threadId, id, p.input[0].text))
      return { turn: { id } }
    },
    'turn/interrupt': (p) => (setImmediate(() => notify('turn/completed', { threadId: p.threadId, turn: { id: p.turnId, status: 'interrupted' } })), {}),
  }
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params, ...answer } = JSON.parse(line)
    if (!method) return answers.get(id)?.(answer)
    if (id === undefined) return
    try {
      send({ id, result: methods[method](params) })
    } catch (err) {
      send({ id, error: { code: -32600, message: err.message } })
    }
  }).on('close', () => process.exit(0))
}
