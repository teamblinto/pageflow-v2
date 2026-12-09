import { ApiError, type ThreadDetail } from '@pageflow/shared'
import { afterEach, describe, expect, test } from 'vitest'
import { createFakeProvider, type FakeScript } from '../../../test/fakeProvider'
import { createRuntime } from '../runtime'
import { addProject, cardOf, isWaiting, reply, setupAi, textOf, toolsOf, watch, type AiTest } from './helpers'

let t: AiTest
afterEach(() => t.cleanup())
const start = (o: Parameters<typeof setupAi>[0] = {}) => (t = setupAi(o))
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
/** A model that works until the test lets it finish. */
function gate() {
  const waiting = new Map<string, () => void>()
  const script: FakeScript = async (turn) => {
    await turn.say(`Working on ${turn.input.prompt}`)
    const { promise, resolve } = Promise.withResolvers<void>()
    waiting.set(turn.input.prompt, resolve)
    turn.signal.addEventListener('abort', () => resolve())
    await promise
    await turn.say('Finished')
  }
  return { script, finish: (prompt: string) => waiting.get(prompt)?.() }
}
const statuses = (...threads: ThreadDetail[]) => threads.map((d) => t.threads.snapshot(t.owner, d.id)).map((d) => d.lastRun?.status)

describe('order', () => {
  test('runs start in the order they came, up to the limit', async () => {
    const g = gate()
    start({ script: g.script, env: { PAGEFLOW_MAX_RUNS: '2' } })
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((text) => t.ask(text)) as [ThreadDetail, ThreadDetail, ThreadDetail, ThreadDetail]
    await t.until(b.id, (x) => textOf(x).includes('Working on b'))
    expect(statuses(a, b, c, d)).toEqual(['running', 'running', 'queued', 'queued'])
    g.finish('b')
    await t.until(c.id, (x) => textOf(x).includes('Working on c'))
    expect(statuses(a, b, c, d)).toEqual(['running', 'done', 'running', 'queued'])
    expect(t.fake.turns.map((x) => x.prompt)).toEqual(['a', 'b', 'c'])
  })

  test('a thread answers one message at a time', async () => {
    const g = gate()
    start({ script: g.script })
    const a = t.ask('a')
    const send = () => t.threads.send(t.owner, a.id, { text: 'b', refs: [], modelId: 'claude-opus' })
    expect(send).toThrow(new ApiError('conflict', 'Wait for the current reply, or stop it first.'))
    expect(t.threads.snapshot(t.owner, a.id).messages.filter((m) => m.role === 'user')).toHaveLength(1)
    await t.until(a.id, (x) => textOf(x) !== '')
    g.finish('a')
    await t.settled(a.id)
    expect(send).not.toThrow()
  })

  test('a run that waits for an answer lets the next one work', async () => {
    start({ env: { PAGEFLOW_MAX_RUNS: '2' } })
    const project = addProject(t, 'Acme')
    t.fake.script = async (turn) => {
      if (turn.input.prompt.startsWith('ask')) await turn.tool('delete', { id: project.id })
      await turn.say('Done')
    }
    const waiting = [1, 2, 3, 4].map((n) => t.ask(`ask ${n}`))
    for (const w of waiting) await t.until(w.id, isWaiting)
    // Four processes are alive, which is all this server has room for.
    const next = t.ask('next')
    await sleep(30)
    expect(statuses(next)).toEqual(['queued'])
    await t.threads.decide(t.owner, cardOf(t.threads.snapshot(t.owner, waiting[0]!.id))!.id, false)
    expect((await t.settled(next.id)).lastRun?.status).toBe('done')
  })

  test('with room for one run, a waiting run keeps its place', async () => {
    start({ env: { PAGEFLOW_MAX_RUNS: '1' } })
    const project = addProject(t, 'Acme')
    t.fake.script = async (turn) => void (turn.input.prompt === 'ask' ? await turn.tool('delete', { id: project.id }) : await turn.say('Hi'))
    const a = t.ask('ask')
    const b = t.ask('b')
    await t.until(a.id, isWaiting)
    await sleep(30)
    expect(statuses(b)).toEqual(['queued'])
  })
})

describe('the reply', () => {
  test('has text, tools and provider activity in order', async () => {
    start({
      script: async (turn) => {
        await turn.say('First I look.')
        await turn.tool('read', { n: 3 })
        await turn.activity('Searched the web', 'coffee')
        await turn.say('One.')
        await turn.say('Two.')
      },
    })
    const d = await t.settled(t.ask('go').id)
    expect(reply(d)?.parts).toMatchObject([
      { type: 'text', text: 'First I look.' },
      { type: 'tool', label: 'Reading', detail: '3 letters', status: 'done' },
      { type: 'tool', label: 'Searched the web', detail: 'coffee', status: 'done' },
      { type: 'text', text: 'One.' },
      { type: 'text', text: 'Two.' },
    ])
    expect(d.lastRun).toMatchObject({ status: 'done', progress: null, error: null })
    expect(reply(d)?.runId).toBe(d.lastRun?.id)
    expect(d.messages[0]?.runId).toBeNull()
  })

  test('a client that joins or returns in the middle sees the same as one that stayed', async () => {
    start({ limits: { liveMs: 5, saveMs: 10_000 }, script: async (turn) => {
      await turn.say('one two three four five six seven eight nine ten', { delayMs: 8 })
      await turn.tool('read', { n: 1 })
      await turn.say('eleven twelve thirteen fourteen', { delayMs: 8 })
    } })
    const { id } = t.ask('count')
    const early = watch(t, id)
    await t.until(id, (d) => textOf(d).includes('four'))
    // What is being typed isn't stored yet, but it is in the snapshot.
    expect(textOf(t.runtime.store.detail(t.runtime.store.anyThread(id)))).not.toContain('four')
    const late = watch(t, id)
    await t.until(id, (d) => textOf(d).includes('twelve'))
    const final = await t.settled(id)
    expect(early.view()).toEqual(final)
    expect(late.view()).toEqual(final)
    const live = early.seen.filter((m) => m.t === 'live')
    expect(live.length).toBeGreaterThan(3)
    expect(early.seen.filter((m) => m.t === 'thread').length).toBe(1)
    expect(early.seen.at(-1)).toMatchObject({ t: 'thread', thread: { activeRun: null } })
  })

  test('is sent to watchers a few times a second, not for every word', async () => {
    start({ limits: { liveMs: 60 }, script: (turn) => turn.say('word '.repeat(60), { delayMs: 2 }) })
    const { id } = t.ask('go')
    const w = watch(t, id)
    const began = Date.now()
    await t.settled(id)
    expect(w.seen.filter((m) => m.t === 'live').length).toBeLessThanOrEqual((Date.now() - began) / 60 + 2)
  })

  test('is stored while it grows', async () => {
    const g = gate()
    start({ script: g.script, limits: { saveMs: 10 } })
    const { id } = t.ask('a')
    await t.until(id, (d) => textOf(d) === 'Working on a')
    await sleep(40)
    expect(textOf(t.runtime.store.detail(t.runtime.store.anyThread(id)))).toBe('Working on a')
  })

  test('shows progress, which ends with the run', async () => {
    const g = gate()
    start({ script: g.script, chat: { setup: (scope, { text }) => {
      scope.progress({ value: 0.5, label: 'Halfway', section: 'hero' })
      return { system: '', prompt: text, tools: [], webSearch: false }
    } } })
    const { id } = t.ask('a')
    expect((await t.until(id, (d) => d.activeRun?.progress !== null)).activeRun?.progress).toEqual({ value: 0.5, label: 'Halfway', section: 'hero' })
    await t.until(id, (d) => textOf(d) !== '')
    g.finish('a')
    expect((await t.settled(id)).lastRun?.progress).toBeNull()
  })

  test('an empty one counts as failed', async () => {
    start({ script: () => undefined })
    expect((await t.settled(t.ask('go').id)).lastRun).toMatchObject({ status: 'failed', error: { code: 'network', message: 'The reply came back empty. Try again.' } })
  })
})

describe('sessions', () => {
  const send = (id: string, modelId = 'claude-opus') => t.threads.send(t.owner, id, { text: 'and then?', refs: [], modelId })

  test('the next message resumes the session of the last', async () => {
    start()
    const { id } = t.ask('hello')
    await t.settled(id)
    await send(id)
    await t.settled(id)
    expect(t.fake.turns.map((x) => [x.prompt, x.resumeSessionId])).toEqual([['hello', null], ['and then?', 'fake-session-1']])
  })

  test('another provider starts with the conversation as text', async () => {
    start()
    const { id } = t.ask('hello')
    await t.settled(id)
    t.codex.setConnection({ status: 'connected' })
    await send(id, 'codex-default')
    await t.settled(id)
    expect(t.codex.turns[0]).toMatchObject({ resumeSessionId: null, prompt: 'Member: hello\n\nYou: Done.\n---\nand then?' })
  })

  test('a lost session is replaced once by the conversation as text', async () => {
    start()
    const { id } = t.ask('hello')
    await t.settled(id)
    t.fake.script = (turn) => (turn.input.resumeSessionId ? { status: 'failed', error: { code: 'resume_failed', message: 'gone' } } : turn.say('Here again.'))
    await send(id)
    expect(textOf(await t.settled(id))).toBe('Here again.')
    expect(t.fake.turns.at(-1)?.prompt).toContain('Member: hello')
    t.fake.script = () => ({ status: 'failed', error: { code: 'resume_failed', message: 'gone' } })
    await send(id)
    expect((await t.settled(id)).lastRun?.status).toBe('failed')
    expect(t.fake.turns).toHaveLength(5)
  })
})

describe('limits and failures', () => {
  test.each([
    ['limit', 'failed', 'ai_limit', 'The Claude plan limit was reached during this reply. Everything done so far is saved. You can go on when the limit resets.'],
    ['signed_out', 'failed', 'ai_unavailable', 'The Claude sign-in expired during this reply. Everything done so far is saved. You can go on once it is reconnected.'],
    ['wrong_billing', 'failed', 'ai_unavailable', 'Claude isn’t signed in with a subscription, so it can’t be used. Everything done so far is saved. You can go on once it is reconnected with one.'],
    ['crashed', 'failed', 'network', 'The reply stopped unexpectedly. Everything done so far is saved. Try again to go on from there.'],
    ['timeout', 'failed', 'network', 'The AI stopped responding. Everything done so far is saved. Try again to go on from there.'],
    ['max_turns', 'interrupted', 'network', 'This needs more steps than one reply can have. Everything done so far is saved. Continue to let it go on.'],
    ['provider', 'failed', 'network', 'Claude couldn’t finish this reply. Everything done so far is saved. Try again to go on from there.'],
  ] as const)('%s', async (code, status, shown, message) => {
    start({ script: () => ({ status: 'failed', error: { code, message: 'C:/secret/path exploded', resetsAt: new Date(Date.now() + 3_600_000).toISOString() } }) })
    const d = await t.settled(t.ask('go').id)
    expect(d.lastRun).toMatchObject({ status, error: { code: shown, message } })
    expect(JSON.stringify(d)).not.toContain('secret')
    expect(t.fake.turns).toHaveLength(1)
  })

  test('what a provider says about a failure is kept without secrets', async () => {
    start({ script: () => ({ status: 'failed', error: { code: 'crashed', message: 'Bearer abcdefghijkl at https://api.test/?key=1 with sk-ant-oat01-abcdefgh exit 3' } }) })
    const { lastRun } = await t.settled(t.ask('go').id)
    expect(t.runtime.store.events(lastRun!.id).find((e) => e.type === 'turn')?.data['message']).toBe('Bearer [token] at [link] with [token] exit 3')
  })

  test('a silent or endless run is ended, also when its process ignores that', async () => {
    const quiet: FakeScript = (turn) => turn.sleep(60_000)
    start({ fake: createFakeProvider({ script: quiet, stubborn: true }), limits: { idleMs: 60, graceMs: 30 } })
    const a = t.ask('a')
    expect((await t.settled(a.id)).lastRun?.error?.message).toContain('The AI stopped responding.')
    await t.runtime.queue.released(a.id)
    expect(t.fake.alive).toBe(0)
  })
  test('working time has a limit, however busy the run is', async () => {
    start({ script: (turn) => turn.say('word '.repeat(5000), { delayMs: 3 }), limits: { wallMs: 80, idleMs: 60 } })
    expect((await t.settled(t.ask('a').id)).lastRun).toMatchObject({ status: 'failed', error: { message: expect.stringContaining('The reply took too long, so it was stopped.') as string } })
  })
  test('waiting for a person doesn’t count', async () => {
    start({ limits: { wallMs: 250, idleMs: 120 } })
    const project = addProject(t, 'Acme')
    t.fake.script = async (turn) => {
      await turn.tool('delete', { id: project.id })
      await turn.say('Done')
    }
    const { id } = t.ask('a')
    const card = cardOf(await t.until(id, isWaiting))
    await sleep(400)
    await t.threads.decide(t.owner, card!.id, true)
    expect((await t.settled(id)).lastRun?.status).toBe('done')
  })
})

describe('stop', () => {
  test('a queued run never starts', async () => {
    const g = gate()
    start({ script: g.script, env: { PAGEFLOW_MAX_RUNS: '1' } })
    const a = t.ask('a')
    const b = t.ask('b')
    await t.threads.stop(t.owner, b.lastRun!.id)
    await t.until(a.id, (d) => textOf(d) !== '')
    g.finish('a')
    await t.settled(a.id)
    await sleep(20)
    expect(statuses(a, b)).toEqual(['done', 'stopped'])
    expect(t.fake.turns).toHaveLength(1)
  })

  test('a working run keeps what it wrote', async () => {
    start({ script: async (turn) => {
      await turn.say('So far')
      await turn.tool('hang')
    } })
    const { id, lastRun } = t.ask('a')
    await t.until(id, (d) => toolsOf(d).length === 1)
    await t.threads.stop(t.owner, lastRun!.id)
    const d = t.threads.snapshot(t.owner, id)
    expect(d).toMatchObject({ activeRun: null, lastRun: { status: 'stopped', error: null } })
    expect(reply(d)?.parts).toMatchObject([{ text: 'So far' }, { type: 'tool', status: 'error', detail: 'Stopped' }])
    await t.threads.stop(t.owner, lastRun!.id)
  })

  test('a waiting run closes its question', async () => {
    start()
    const project = addProject(t, 'Acme')
    t.fake.script = async (turn) => void (await turn.tool('delete', { id: project.id }))
    const { id, lastRun } = t.ask('a')
    const card = cardOf(await t.until(id, isWaiting))
    await t.threads.stop(t.owner, lastRun!.id)
    expect(cardOf(t.threads.snapshot(t.owner, id))).toMatchObject({ status: 'declined', decidedBy: null })
    expect(() => t.threads.decide(t.owner, card!.id, true)).toThrow('This request was already answered or has expired.')
    await t.runtime.queue.released(id)
    expect(t.did).toEqual([])
  })

  test('the next run in the thread waits until the old process is gone', async () => {
    start({ fake: createFakeProvider({ stubborn: true, script: (turn) => turn.sleep(60_000) }), limits: { graceMs: 60 } })
    const { id, lastRun } = t.ask('a')
    await t.until(id, () => t.fake.turns.length === 1)
    await t.threads.stop(t.owner, lastRun!.id)
    t.fake.script = (turn) => turn.say(`${t.fake.alive} alive`)
    await t.threads.send(t.owner, id, { text: 'b', refs: [], modelId: 'claude-opus' })
    expect(textOf(await t.settled(id))).toBe('1 alive')
  })

  test('inside a transaction that fails, the run goes on', async () => {
    const g = gate()
    start({ script: g.script })
    const { id, lastRun } = t.ask('a')
    await t.until(id, (d) => textOf(d) !== '')
    expect(() =>
      t.db.tx(() => {
        t.threads.stopRuns({ userId: t.owner.userId })
        throw new Error('rolled back')
      }),
    ).toThrow('rolled back')
    expect(t.runtime.store.run(lastRun!.id)?.status).toBe('running')
    g.finish('a')
    expect(textOf(await t.settled(id))).toBe('Working on a|Finished')
  })
})

describe('profiles', () => {
  test('the server’s own check gives the model one more turn', async () => {
    const asked: string[] = []
    start({ chat: { review: () => Promise.resolve(asked.push('review') > 5 ? null : 'Two links are broken.') } })
    const { id } = t.ask('go')
    expect(textOf(await t.settled(id))).toBe('Done.|Done.')
    expect(asked).toHaveLength(1)
    expect(t.fake.turns.map((x) => [x.prompt, x.resumeSessionId])).toEqual([['go', null], ['Two links are broken.', 'fake-session-1']])
    expect(t.db.one<{ usage: string }>('SELECT usage FROM runs')?.usage).toBe('{"inputTokens":20,"outputTokens":10,"turns":2}')
  })

  test('hear about every ending, in the same transaction', async () => {
    const heard: string[] = []
    const settled = (_: unknown, outcome: string) => {
      // The run is over for everybody who looks, and it can still be undone.
      heard.push(`${outcome} ${t.db.raw.isTransaction} ${t.db.one<{ n: number }>("SELECT count(*) AS n FROM runs WHERE status IN ('queued','running','waiting')")?.n}`)
      return [{ type: 'revision' as const, rev: 4, changed: ['Hero'] }]
    }
    start({ chat: { settled } })
    expect(reply(await t.settled(t.ask('a').id))?.parts.at(-1)).toEqual({ type: 'revision', rev: 4, changed: ['Hero'] })
    t.fake.script = () => ({ status: 'failed', error: { code: 'crashed', message: '' } })
    await t.settled(t.ask('b').id)
    t.fake.script = (turn) => turn.sleep(60_000)
    await t.threads.stop(t.owner, t.ask('c').lastRun!.id)
    expect(heard).toEqual(['finished true 0', 'failed true 0', 'stopped true 0'])
  })

  test('that throw don’t keep a run from ending', async () => {
    start({ chat: { settled: () => {
      t.db.run("UPDATE threads SET title = 'half done'")
      throw new Error('broken')
    } } })
    const d = await t.settled(t.ask('a').id)
    expect(d).toMatchObject({ title: 'a', lastRun: { status: 'done' } })
  })
  test('that can’t set up a run fail it without details', async () => {
    start({ chat: { setup: () => Promise.reject(new Error('C:/secret')) } })
    expect((await t.settled(t.ask('a').id)).lastRun).toMatchObject({ status: 'failed', error: { code: 'network', message: expect.stringMatching(/^The reply stopped unexpectedly\. Everything/) as string } })
  })
})

describe('restart', () => {
  /** The same database in a new process. */
  function reboot(cleanStart: boolean) {
    const outcomes: string[] = []
    t.cleanStart = cleanStart
    const setup = (_: unknown, input: { text: string }) => ({ system: '', prompt: input.text, tools: [], webSearch: false })
    const runtime = createRuntime(t, { profiles: { build: { setup }, chat: { setup, settled: (_, outcome) => (outcomes.push(outcome), []) } } })
    Object.assign(t, { ai: runtime.ai, threads: runtime.threads, runtime })
    return { start: runtime.start, outcomes }
  }

  test('what was running or waiting is interrupted', async () => {
    start()
    const project = addProject(t, 'Acme')
    t.fake.script = async (turn) => void (turn.input.prompt === 'a' ? await turn.tool('hang') : await turn.tool('delete', { id: project.id }))
    const a = t.ask('a')
    const b = t.ask('b')
    await t.until(a.id, (d) => toolsOf(d).length === 1)
    await t.until(b.id, isWaiting)
    const { start: boot, outcomes } = reboot(false)
    boot()
    expect(statuses(a, b)).toEqual(['interrupted', 'interrupted'])
    expect(outcomes).toEqual(['interrupted', 'interrupted'])
    expect(toolsOf(t.threads.snapshot(t.owner, a.id))[0]).toMatchObject({ status: 'error', detail: 'Stopped' })
    const card = cardOf(t.threads.snapshot(t.owner, b.id))
    expect(card?.status).toBe('expired')
    expect(() => t.threads.decide(t.owner, card!.id, true)).toThrow('already answered or has expired')
  })

  test.each([[true, 'done'], [false, 'interrupted']] as const)('a run that never started, after a clean stop %s: %s', async (clean, expected) => {
    const g = gate()
    start({ script: g.script, env: { PAGEFLOW_MAX_RUNS: '1' } })
    const a = t.ask('a')
    const b = t.ask('b')
    await t.until(a.id, (d) => textOf(d) !== '')
    await t.runtime.stop()
    expect(statuses(a, b)).toEqual(['interrupted', 'queued'])
    expect(t.fake.alive).toBe(0)
    t.fake.script = (turn) => turn.say(turn.input.prompt)
    reboot(clean).start()
    await t.settled(b.id)
    expect(statuses(a, b)).toEqual(['interrupted', expected])
  })

  test('an interrupted reply continues in its session, and one that never started starts over', async () => {
    const g = gate()
    start({ script: g.script, env: { PAGEFLOW_MAX_RUNS: '1' } })
    const a = t.ask('a')
    const b = t.ask('b')
    await t.until(a.id, (d) => textOf(d) !== '')
    reboot(false).start()
    t.fake.script = (turn) => turn.say('Continued.')
    for (const d of [a, b]) {
      await t.threads.continueRun(t.owner, d.lastRun!.id)
      await t.settled(d.id)
    }
    const [, second, third] = t.fake.turns
    expect(second).toMatchObject({ resumeSessionId: 'fake-session-1' })
    expect(second?.prompt).toMatch(/^Your last reply ended before it was finished\.[^]*The request was:\n\na$/)
    expect(third).toMatchObject({ prompt: 'b', resumeSessionId: null })
    const d = t.threads.snapshot(t.owner, a.id)
    expect(d.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant'])
    expect(() => t.threads.continueRun(t.owner, a.lastRun!.id)).toThrow('This reply can’t be continued.')
    expect(() => t.threads.continueRun(t.owner, d.lastRun!.id)).toThrow('This reply can’t be continued.')
  })

  test('old events go, newer ones stay', async () => {
    start({ script: async (turn) => {
      await turn.tool('read', { n: 2 })
      await turn.say('ok')
    } })
    const { lastRun } = await t.settled(t.ask('a').id)
    const { store } = t.runtime
    expect(store.events(lastRun!.id).map((e) => e.type)).toEqual(['start', 'tool', 'turn', 'end'])
    expect(store.events(lastRun!.id)[1]?.data).toMatchObject({ tool: 'read', args: '{"n":2}', ok: true, detail: '2 letters' })
    expect(store.deleteOldEvents(Date.now() + 13 * 86_400_000)).toBe(0)
    expect(store.deleteOldEvents(Date.now() + 15 * 86_400_000)).toBe(4)
  })
})
