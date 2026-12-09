import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { BusEvent } from '../../bus'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { call } from '../../../test/helpers'
import { saveWorkspaceSettings } from '../../members/settings'
import { nowIso } from '../../util'
import { keepRunCounts } from '../store'
import { chatTitle } from '../threads'
import { addProject, setupAi, textOf, type AiTest } from './helpers'

let t: AiTest
let events: BusEvent[]
beforeEach(() => {
  t = setupAi()
  events = []
  t.bus.on((e) => events.push(e))
})
afterEach(() => t.cleanup())
const opus = { refs: [], modelId: 'claude-opus' }

describe('chats', () => {
  test('are private to their author', async () => {
    const { id, lastRun } = t.ask('my salary', t.member)
    await t.settled(id, t.member)
    const none = 'This chat doesn’t exist.'
    expect(t.threads.list(t.owner)).toEqual([])
    expect(t.threads.list(t.member)).toMatchObject([{ id, title: 'my salary' }])
    expect(() => t.threads.snapshot(t.owner, id)).toThrow(none)
    expect(() => t.threads.send(t.owner, id, { text: 'hi', ...opus })).toThrow(none)
    expect(() => t.threads.rename(t.owner, id, 'x')).toThrow(none)
    expect(() => t.threads.remove(t.owner, id)).toThrow(none)
    expect(() => t.threads.stop(t.owner, lastRun!.id)).toThrow('This reply doesn’t exist.')
    expect(() => t.threads.continueRun(t.owner, lastRun!.id)).toThrow('This reply doesn’t exist.')
    const changes = events.filter((e) => e.kind === 'change' && e.topic === 'threads')
    expect(changes.length).toBeGreaterThan(1)
    for (const e of changes) expect(e).toMatchObject({ id, to: t.member.userId })
  })

  test('are called after their first message', () => {
    expect(chatTitle('  Hello\n there ')).toBe('Hello there')
    expect(chatTitle('a'.repeat(48))).toHaveLength(48)
    expect(chatTitle(`${'a'.repeat(46)} bcd`)).toBe(`${'a'.repeat(46)}…`)
  })

  test('can be renamed and are listed by last use', async () => {
    const a = t.ask('first')
    const b = t.ask('second')
    await t.settled(a.id)
    await t.settled(b.id)
    t.db.run("UPDATE threads SET updated_at = '2026-01-01T00:00:00.000Z'")
    await t.threads.send(t.owner, a.id, { text: 'again', ...opus })
    await t.threads.rename(t.owner, b.id, '  ')
    expect(t.threads.list(t.owner)).toMatchObject([{ title: 'first' }, { title: 'Untitled chat' }])
    await t.settled(a.id)
  })

  test('that are deleted stop, leave nothing behind and still count as usage', async () => {
    t.fake.script = (turn) => turn.say('word '.repeat(1000), { delayMs: 5 })
    const { id } = t.ask('go')
    await t.until(id, (d) => textOf(d) !== '')
    const folder = join(t.config.homeDir, 'runs', id)
    expect(existsSync(folder)).toBe(true)
    await t.threads.remove(t.owner, id)
    await t.runtime.queue.released(id)
    for (const table of ['threads', 'messages', 'runs', 'run_events']) expect(t.db.one<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)?.n).toBe(0)
    await expect.poll(() => existsSync(folder)).toBe(false)
    expect(t.fake.alive).toBe(0)
    expect(events.filter((e) => e.kind === 'thread').at(-1)).toMatchObject({ message: { t: 'gone', threadId: id } })
    expect(await t.ai.usage(t.owner)).toMatchObject([{ name: 'Olive Owner', runs: 1, lastRunAt: expect.any(String) as string }, { name: 'Max Member', runs: 0, lastRunAt: null }])
  })
})

describe('mentions', () => {
  test('get their names from the database and are stored once', async () => {
    const project = addProject(t, 'Acme')
    const fake = { ...project, label: 'Something else' }
    const d = await t.threads.create(t.owner, { text: 'look', refs: [fake, fake], modelId: 'claude-opus' })
    expect(d.messages[0]?.refs).toEqual([project])
    expect(t.db.all('SELECT kind, asset_id, relation FROM thread_refs')).toEqual([{ kind: 'project', asset_id: project.id, relation: 'mentioned' }])
    await t.settled(d.id)
  })
  test.each(['project', 'form', 'template', 'submission'] as const)('of a %s that doesn’t exist are refused', (kind) => {
    expect(() => t.threads.create(t.owner, { text: 'look', refs: [{ kind, id: 'nope', label: 'Old' }], modelId: 'claude-opus' })).toThrow('“Old” doesn’t exist any more.')
    expect(t.threads.list(t.owner)).toEqual([])
  })
  test('of something in the trash are refused', () => {
    const gone = addProject(t, 'Gone', { deleted: true })
    expect(() => t.threads.create(t.owner, { text: 'look', refs: [gone], modelId: 'claude-opus' })).toThrow('“Gone” doesn’t exist any more.')
  })
})

describe('projects', () => {
  const open = (prompt: string | null = 'Build it') => {
    const project = addProject(t, 'Acme')
    return { project, id: t.threads.openBuild(t.owner, { projectId: project.id, title: 'Acme', prompt }) }
  }
  test('share their conversation', async () => {
    const { project, id } = open()
    expect((await t.settled(id, t.member)).lastRun?.kind).toBe('build')
    expect(await t.threads.send(t.member, id, { text: 'shorter', ...opus })).toMatchObject({ kind: 'build', projectId: project.id, lastRun: { kind: 'change', startedBy: t.member.userId } })
    await t.settled(id)
    expect((await t.threads.send(t.owner, id, { text: 'Fix the checks', fix: true, ...opus })).lastRun?.kind).toBe('fix')
    await t.settled(id)
    expect(t.threads.list(t.owner)).toEqual([])
    expect(() => t.threads.remove(t.owner, id)).toThrow('This conversation belongs to its project.')
    t.db.run("UPDATE projects SET name = 'Renamed'")
    expect(t.threads.snapshot(t.owner, id).title).toBe('Renamed')
    expect(events).toContainEqual({ kind: 'change', topic: 'projects', id: project.id, to: null })
  })
  test('that are purged still count as usage', async () => {
    const { project, id } = open()
    await t.settled(id)
    await t.threads.send(t.member, id, { text: 'shorter', ...opus })
    await t.settled(id)
    await t.settled(t.ask('chat').id)
    const before = await t.ai.usage(t.owner)
    expect(before.map((u) => u.runs)).toEqual([2, 1])
    t.db.tx(() => {
      keepRunCounts(t.db, project.id)
      t.db.run('DELETE FROM projects WHERE id = ?', project.id)
    })
    expect(t.db.all('SELECT 1 FROM runs')).toHaveLength(1)
    expect(await t.ai.usage(t.owner)).toEqual(before)
  })
  test('can have one without a first message', () => {
    const { id } = open(null)
    expect(t.threads.snapshot(t.owner, id)).toMatchObject({ messages: [], lastRun: null })
  })
  test('in the trash have none, and come back with it', async () => {
    t.fake.script = (turn) => turn.sleep(60_000)
    const { project, id } = open()
    t.db.tx(() => {
      t.db.run('UPDATE projects SET deleted_at = ?, deleted_by = ?', nowIso(), t.owner.userId)
      t.threads.stopRuns({ projectId: project.id })
    })
    expect(() => t.threads.snapshot(t.owner, id)).toThrow('This chat doesn’t exist.')
    expect(events.filter((e) => e.kind === 'thread').at(-1)).toMatchObject({ message: { t: 'gone' } })
    await t.runtime.queue.released(id)
    expect(t.fake.alive).toBe(0)
    t.db.run('UPDATE projects SET deleted_at = NULL, deleted_by = NULL')
    expect(t.threads.snapshot(t.owner, id).lastRun?.status).toBe('stopped')
  })
  test('don’t open when the AI can’t build', () => {
    t.fake.setConnection({ status: 'disconnected' })
    expect(() => open()).toThrow('Claude isn’t connected. The owner can connect it in Settings.')
    expect(t.db.all('SELECT 1 FROM threads')).toEqual([])
  })
  test('are built by whichever AI is connected', async () => {
    t.fake.setConnection({ status: 'expired' })
    t.codex.setConnection({ status: 'connected' })
    expect((await t.settled(open().id)).lastRun).toMatchObject({ modelId: 'codex-default', status: 'done' })
  })
})

test('a removed member’s runs stop', async () => {
  t.fake.script = (turn) => turn.sleep(60_000)
  const mine = t.ask('a', t.member)
  const other = t.ask('b')
  t.threads.stopRuns({ userId: t.member.userId })
  expect(t.threads.snapshot(t.member, mine.id).lastRun?.status).toBe('stopped')
  expect(t.threads.snapshot(t.owner, other.id).lastRun?.status).toBe('running')
  await t.runtime.queue.released(mine.id)
})

describe('connections', () => {
  const at = '2030-05-06T14:30:00.000Z'
  test.each([
    [{ status: 'expired' }, 'ai_unavailable', 'The Claude sign-in has expired. You can use Claude again once it is reconnected.'],
    [{ status: 'limited', resetsAt: at }, 'ai_limit', 'The Claude plan limit is reached. You can use Claude again when the limit resets.'],
    [{ status: 'disconnected' }, 'ai_unavailable', 'Claude isn’t connected. The owner can connect it in Settings.'],
  ] as const)('%o', async (state, code, message) => {
    t.fake.setConnection(state)
    expect((await t.ai.models(t.owner)).map((m) => m.available)).toEqual([false, false, false])
    await expect(call(t, t.owner, 'threads.create', { text: 'hi', ...opus })).rejects.toMatchObject({ code, message })
  })
  test('members can be kept from using AI', async () => {
    saveWorkspaceSettings(t.db, { membersCanUseAi: false })
    expect((await t.ai.models(t.member)).map((m) => m.available)).toEqual([false, false, false])
    expect((await t.ai.models(t.owner)).map((m) => m.available)).toEqual([true, true, false])
    expect(() => t.ask('hi', t.member)).toThrow('The owner has turned off AI for members.')
    const d = t.ask('hi')
    await t.settled(d.id)
  })
  test('are made and ended by the owner, and recorded', async () => {
    t.fake.setConnection({ status: 'disconnected' })
    await expect(t.ai.startClaudeSignIn(t.member)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await t.ai.startClaudeSignIn(t.owner)).toEqual({ url: expect.stringMatching(/^https:/) as string })
    await expect(t.ai.completeClaudeSignIn(t.owner, '123')).rejects.toMatchObject({ code: 'invalid', fields: { code: 'That code didn’t work. Copy the whole code and try again.' } })
    expect(await t.ai.completeClaudeSignIn(t.owner, ' 123456 ')).toMatchObject({ status: 'connected' })
    await expect(t.ai.saveClaudeToken(t.owner, 'sk-ant-api-1')).rejects.toMatchObject({ fields: { token: 'This isn’t a setup token. It starts with sk-ant-oat.' } })
    expect(await t.ai.saveClaudeToken(t.owner, 'sk-ant-oat01-abc')).toMatchObject({ plan: 'Setup token' })
    await t.ai.startCodexSignIn(t.owner)
    await t.ai.cancelCodexSignIn(t.owner)
    await expect(t.ai.pollCodexSignIn(t.owner)).rejects.toMatchObject({ code: 'expired' })
    await t.ai.startCodexSignIn(t.owner)
    expect(await t.ai.pollCodexSignIn(t.owner)).toMatchObject({ provider: 'codex', status: 'connected' })

    t.fake.script = (turn) => turn.sleep(60_000)
    const { id } = t.ask('go')
    await t.ai.disconnect(t.owner, 'claude')
    expect(t.threads.snapshot(t.owner, id).lastRun).toMatchObject({ status: 'stopped', error: { message: 'Claude was disconnected, so this reply was stopped. Everything done so far is saved.' } })
    expect((await t.ai.connections(t.member)).map((c) => c.status)).toEqual(['disconnected', 'connected'])
    expect(t.db.all<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'ai.%'").map((x) => x.action)).toEqual(['ai.connected', 'ai.connected', 'ai.connected', 'ai.disconnected'])
    expect(JSON.stringify(t.db.all('SELECT data FROM audit_log'))).not.toContain('sk-ant')
  })
})
