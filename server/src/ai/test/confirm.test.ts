import type { AssetRef } from '@pageflow/shared'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { saveWorkspaceSettings } from '../../members/settings'
import { nowIso } from '../../util'
import { addProject, cardOf, isWaiting, reply, setupAi, toolsOf, type AiTest } from './helpers'

let t: AiTest
let project: AssetRef
let told: { text: string; isError: boolean }[]
beforeEach(() => {
  t = setupAi()
  project = addProject(t, 'Acme')
  told = []
})
afterEach(() => t.cleanup())

/** The model calls these tools one after another. */
const calls = (...list: [string, unknown][]) => {
  t.fake.script = async (turn) => {
    for (const [name, args] of list) told.push(await turn.tool(name, args))
    await turn.say('Done.')
  }
}
const removeProject = () => t.db.run('UPDATE projects SET deleted_at = ?, deleted_by = ? WHERE id = ?', nowIso(), t.owner.userId, project.id)
const row = (id: string) => t.db.one<{ status: string; decided_by: string | null; args: string }>('SELECT status, decided_by, args FROM confirmations WHERE id = ?', id)
const openBuild = (as = t.owner) => {
  const id = t.threads.openBuild(as, { projectId: project.id, title: 'Acme', prompt: 'Build it' })
  return t.until(id, isWaiting, as)
}

describe('when to ask', () => {
  test('a change to something the chat doesn’t know asks first', async () => {
    calls(['edit', { id: project.id, to: 'blue' }])
    const d = await t.until(t.ask('go').id, isWaiting)
    expect(cardOf(d)).toMatchObject({ kind: 'write', title: `Change ${project.id}?`, confirmLabel: 'Change', target: project, details: [{ label: 'To', value: 'blue' }], status: 'pending', decidedBy: null })
    const left = Date.parse(cardOf(d)!.expiresAt) - Date.now()
    expect(left).toBeGreaterThan(4.9 * 60_000)
    expect(left).toBeLessThanOrEqual(5 * 60_000)
    expect(t.did).toEqual([])
  })
  test('what a member mentioned, and what the chat created, can be changed', async () => {
    t.fake.script = async (turn) => {
      const { text } = await turn.tool('create', { name: 'New' })
      await turn.tool('edit', { id: text, to: 'red' })
      await turn.tool('edit', { id: project.id, to: 'blue' })
      await turn.say('Done.')
    }
    const d = await t.threads.create(t.owner, { text: 'go', refs: [project], modelId: 'claude-opus' })
    expect(cardOf(await t.settled(d.id))).toBeUndefined()
    expect(t.did).toEqual(['create New', expect.stringMatching(/^edit prj_\w+ red as owner$/), `edit ${project.id} blue as owner`])
  })
  test('deleting asks even then', async () => {
    calls(['delete', { id: project.id }])
    const d = await t.threads.create(t.owner, { text: 'go', refs: [project], modelId: 'claude-opus' })
    expect(cardOf(await t.until(d.id, isWaiting))?.kind).toBe('destructive')
  })
  test('a project’s own conversation edits it freely, but not another project', async () => {
    const other = addProject(t, 'Other')
    calls(['edit', { id: project.id, to: 'blue' }], ['edit', { id: other.id, to: 'blue' }])
    const d = await openBuild()
    expect(t.did).toEqual([`edit ${project.id} blue as owner`])
    expect(cardOf(d)?.target).toEqual(other)
  })
})

describe('the answer', () => {
  test('approved: exactly what was shown happens', async () => {
    calls(['edit', { id: project.id, to: 'blue' }])
    const { id } = t.ask('go')
    const card = cardOf(await t.until(id, isWaiting))!
    expect(JSON.parse(row(card.id)!.args)).toEqual({ id: project.id, to: 'blue' })
    await t.threads.decide(t.owner, card.id, true)
    const d = await t.settled(id)
    expect(reply(d)?.parts).toMatchObject([{ type: 'confirmation', status: 'approved', decidedBy: t.owner.userId }, { type: 'tool', label: 'Editing', status: 'done' }, { type: 'text' }])
    expect(t.did).toEqual([`edit ${project.id} blue as owner`])
    expect(row(card.id)).toMatchObject({ status: 'approved', decided_by: t.owner.userId })
    expect(t.db.one('SELECT actor_id, target_id FROM audit_log WHERE action = ?', 'ai.approved')).toEqual({ actor_id: t.owner.userId, target_id: project.id })
  })
  test('the stored arguments run, whatever happens to the ones in memory', async () => {
    const args = { id: project.id, to: 'blue' }
    calls(['edit', args])
    const { id } = t.ask('go')
    const card = cardOf(await t.until(id, isWaiting))!
    args.to = 'changed behind your back'
    await t.threads.decide(t.owner, card.id, true)
    await t.settled(id)
    expect(t.did).toEqual([`edit ${project.id} blue as owner`])
  })
  test('declined: nothing happens, and asking for the same again doesn’t bother anybody', async () => {
    calls(['delete', { id: project.id }], ['delete', { id: project.id }])
    const { id } = t.ask('go')
    await t.threads.decide(t.owner, cardOf(await t.until(id, isWaiting))!.id, false)
    const d = await t.settled(id)
    expect(reply(d)?.parts.filter((p) => p.type === 'confirmation')).toHaveLength(1)
    expect(told.map((x) => x.isError)).toEqual([true, true])
    expect(told[0]?.text).toContain('Don’t try it again')
    expect(t.did).toEqual([])
  })
  test('expired: the model is told, and later questions in this reply aren’t asked', async () => {
    await t.cleanup()
    t = setupAi({ limits: { confirmMs: 60 } })
    project = addProject(t, 'Acme')
    calls(['delete', { id: project.id }], ['edit', { id: project.id, to: 'x' }])
    const { id } = t.ask('go')
    const card = cardOf(await t.until(id, isWaiting))!
    const d = await t.settled(id)
    expect(cardOf(d)).toMatchObject({ status: 'expired', decidedBy: null })
    expect(told.map((x) => x.text)).toEqual([expect.stringContaining('Nobody answered in time'), expect.stringContaining('Nobody answered in time')])
    expect(() => t.threads.decide(t.owner, card.id, true)).toThrow('This request was already answered or has expired.')
    expect(t.did).toEqual([])
  })
  test('an answer that comes a moment too late doesn’t count, even if the timer is slow', async () => {
    calls(['delete', { id: project.id }])
    const { id } = t.ask('go')
    const card = cardOf(await t.until(id, isWaiting))!
    t.db.run('UPDATE confirmations SET expires_at = ?', new Date(Date.now() - 1).toISOString())
    expect(() => t.threads.decide(t.owner, card.id, true)).toThrow('has expired')
    expect(cardOf(await t.settled(id))?.status).toBe('expired')
    expect(t.did).toEqual([])
  })
  test('only the first counts', async () => {
    calls(['delete', { id: project.id }])
    const { id } = t.ask('go')
    const card = cardOf(await t.until(id, isWaiting))!
    await t.threads.decide(t.owner, card.id, true)
    expect(() => t.threads.decide(t.owner, card.id, false)).toThrow('already answered')
    await t.settled(id)
    expect(t.did).toEqual([`delete ${project.id} as owner`])
  })
  test('two changes at once are asked one after the other', async () => {
    t.fake.script = async (turn) => {
      await Promise.all([turn.tool('edit', { id: project.id, to: 'a' }), turn.tool('edit', { id: project.id, to: 'b' })])
      await turn.say('Done.')
    }
    const { id } = t.ask('go')
    for (const n of [1, 2]) {
      const d = await t.until(id, (x) => isWaiting(x) && reply(x)!.parts.filter((p) => p.type === 'confirmation').length === n)
      const cards = reply(d)!.parts.filter((p) => p.type === 'confirmation')
      expect(cards.filter((c) => c.status === 'pending')).toHaveLength(1)
      await t.threads.decide(t.owner, cards.at(-1)!.id, true)
    }
    await t.settled(id)
    expect(t.did).toEqual(['a', 'b'].map((to) => `edit ${project.id} ${to} as owner`))
  })
})

describe('who', () => {
  test('a chat’s question is only for its author', async () => {
    calls(['delete', { id: project.id }])
    const { id } = t.ask('go', t.member)
    const card = cardOf(await t.until(id, isWaiting, t.member))!
    expect(() => t.threads.decide(t.owner, card.id, true)).toThrow('This request doesn’t exist.')
    expect(() => t.threads.decide(t.owner, 'conf_none', true)).toThrow('This request doesn’t exist.')
  })
  test('in a project any member may answer, with no more rights than their own', async () => {
    calls(['delete', { id: project.id }])
    const d = await openBuild()
    await t.threads.decide(t.member, cardOf(d)!.id, true)
    await t.settled(d.id)
    expect(t.did).toEqual([`delete ${project.id} as member`])
  })
  test('the owner’s approval gives a member’s run no more rights', async () => {
    calls(['delete', { id: project.id }])
    const d = await openBuild(t.member)
    await t.threads.decide(t.owner, cardOf(d)!.id, true)
    await t.settled(d.id)
    expect(t.did).toEqual([`delete ${project.id} as member`])
  })
})

describe('what changed while waiting', () => {
  test('the target is gone', async () => {
    calls(['delete', { id: project.id }])
    const { id } = t.ask('go')
    const card = cardOf(await t.until(id, isWaiting))!
    removeProject()
    await t.threads.decide(t.owner, card.id, true)
    expect(toolsOf(await t.settled(id))).toMatchObject([{ label: 'Deleting', status: 'error', detail: 'This project doesn’t exist or was deleted.' }])
    expect(t.did).toEqual([])
  })
  test('the member was removed', async () => {
    calls(['delete', { id: project.id }])
    const d = await openBuild(t.member)
    // Without the call that normally stops their runs.
    t.db.run('UPDATE users SET removed_at = ? WHERE id = ?', nowIso(), t.member.userId)
    await t.threads.decide(t.owner, cardOf(d)!.id, true)
    expect((await t.settled(d.id)).lastRun).toMatchObject({ status: 'stopped', error: { code: 'ai_unavailable', message: 'The person who started this is no longer a member.' } })
    expect(t.did).toEqual([])
  })
  test('AI was turned off for members', async () => {
    calls(['delete', { id: project.id }])
    const { id } = t.ask('go', t.member)
    await t.until(id, isWaiting, t.member)
    saveWorkspaceSettings(t.db, { membersCanUseAi: false })
    t.bus.change('workspace')
    expect(t.threads.snapshot(t.member, id)).toMatchObject({ activeRun: null, lastRun: { status: 'stopped', error: { message: 'The owner has turned off AI for members.' } } })
  })
})

describe('tools', () => {
  test('wrong arguments come back with what to fix, and the chat doesn’t show them', async () => {
    calls(['read', { n: 'three', extra: 1 }], ['read', null])
    const d = await t.settled(t.ask('go').id)
    expect(toolsOf(d)).toEqual([])
    expect(told[0]?.isError).toBe(true)
    expect(told[0]?.text).toMatch(/aren’t valid[^]*- n: .*number[^]*extra/)
    expect(told[1]?.text).toContain('- n:')
  })
  test('a service’s refusal reaches the model, an unexpected error doesn’t', async () => {
    calls(['refuse', {}], ['crash', {}])
    const d = await t.settled(t.ask('go').id)
    expect(told).toMatchObject([{ isError: true, text: 'Not like this.\n- name: Too long' }, { isError: true }])
    expect(told[1]?.text).toContain('problem on the server')
    expect(JSON.stringify([told, d])).not.toContain('secret')
    expect(toolsOf(d)).toMatchObject([{ status: 'error', detail: 'Not like this.' }, { status: 'error', detail: 'Something went wrong.' }])
  })
  test('a long result is cut, and says so', async () => {
    calls(['read', { n: 60_000 }], ['read', { n: 60_010 }])
    await t.settled(t.ask('go').id)
    expect(told[0]?.text).toHaveLength(60_000)
    expect(told[1]?.text).toMatch(/x\n…\[10 more characters were cut off\. Ask for a smaller part\.\]$/)
  })
  test('the schema a model sees is strict and short', async () => {
    await t.settled(t.ask('go').id)
    expect(t.fake.turns[0]?.tools.find((x) => x.name === 'read')).toMatchObject({ readOnly: true, jsonSchema: { type: 'object', properties: { n: { type: 'integer', minimum: 1 } }, required: ['n'], additionalProperties: false } })
    expect(JSON.stringify(t.fake.turns[0]?.tools.map((x) => x.jsonSchema))).not.toContain('$schema')
  })
})
