import type { RoadmapItem, RoadmapItemInput } from '@pageflow/shared'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { call, setup, type TestContext } from '../../test/helpers'
import type { BusEvent } from '../bus'

let t: TestContext
let events: BusEvent[]
beforeEach(() => {
  t = setup({ env: { NODE_ENV: 'test', PAGEFLOW_RATE_LIMIT_SCALE: '1000' } })
  events = []
  t.bus.on((event) => events.push(event))
})
afterEach(() => t.cleanup())

const roadmap = () => call(t, t.owner, 'roadmap.get')
const find = async (title: string): Promise<RoadmapItem> => (await roadmap()).flatMap((p) => p.items).find((i) => i.title === title)!
const input = (patch: Partial<RoadmapItemInput> = {}): RoadmapItemInput => ({ phaseId: 'rph_1', title: 'Dark mode', description: '', status: 'not_started', plannedDate: null, steps: [], ...patch })

describe('the roadmap', () => {
  it('starts with what is planned, for members too', async () => {
    const phases = await call(t, t.member, 'roadmap.get')
    expect(phases.map((p) => [p.title, p.items.map((i) => i.title)])).toEqual([
      ['Phase 1: Redesign, role management and export', ['App redesign', 'Role management', 'Project management', 'Form emails', 'HTML export']],
      ['Phase 2: AI workflows and WordPress', ['AI-powered workflows', 'WordPress integration']],
      ['Phase 3: More integrations', ['Shopify', 'Unbounce', 'Webflow', 'HubSpot', 'GoHighLevel']],
    ])
    for (const item of phases.flatMap((p) => p.items)) {
      expect(item).toMatchObject({ status: 'not_started', plannedDate: null })
      expect(item.steps.length).toBeGreaterThan(1)
      expect(item.steps.every((s) => !s.done)).toBe(true)
    }
  })

  it('is changed only by the owner, whichever way the service is called', async () => {
    const before = await roadmap()
    const refused = { code: 'forbidden' }
    expect(() => t.roadmap.addPhase(t.member, 'x')).toThrow(expect.objectContaining(refused))
    expect(() => t.roadmap.renamePhase(t.member, 'rph_1', 'x')).toThrow(expect.objectContaining(refused))
    expect(() => t.roadmap.movePhase(t.member, 'rph_1', 1)).toThrow(expect.objectContaining(refused))
    expect(() => t.roadmap.removePhase(t.member, 'rph_1')).toThrow(expect.objectContaining(refused))
    expect(() => t.roadmap.addItem(t.member, input())).toThrow(expect.objectContaining(refused))
    expect(() => t.roadmap.updateItem(t.member, 'rit_1', { title: 'x' })).toThrow(expect.objectContaining(refused))
    expect(() => t.roadmap.moveItem(t.member, 'rit_1', 1)).toThrow(expect.objectContaining(refused))
    expect(() => t.roadmap.removeItem(t.member, 'rit_1')).toThrow(expect.objectContaining(refused))
    expect(() => t.roadmap.setStepDone(t.member, 'rst_1_1', true)).toThrow(expect.objectContaining(refused))
    await expect(call(t, t.member, 'roadmap.setStepDone', 'rst_1_1', true)).rejects.toMatchObject(refused)
    expect(await roadmap()).toEqual(before)
    expect(events).toEqual([])
  })

  it('announces a change to everyone', async () => {
    await call(t, t.owner, 'roadmap.setStepDone', 'rst_1_1', true)
    expect(events).toEqual([{ kind: 'change', topic: 'roadmap', id: null, to: null }])
    expect((await find('App redesign')).steps.map((s) => s.done)).toEqual([true, false, false])
  })
})

describe('phases', () => {
  it('are added last, renamed and moved', async () => {
    const added = (await call(t, t.owner, 'roadmap.addPhase', '  Phase 4:\n Later ')).at(-1)!
    expect(added).toMatchObject({ title: 'Phase 4: Later', items: [] })
    await call(t, t.owner, 'roadmap.renamePhase', added.id, 'Someday')
    expect((await call(t, t.owner, 'roadmap.movePhase', added.id, 0)).map((p) => p.title.slice(0, 7))).toEqual(['Someday', 'Phase 1', 'Phase 2', 'Phase 3'])
    expect((await call(t, t.owner, 'roadmap.movePhase', added.id, 99)).at(-1)!.id).toBe(added.id)
    await expect(call(t, t.owner, 'roadmap.addPhase', ' ')).rejects.toMatchObject({ code: 'invalid', fields: { title: 'Enter a title.' } })
    await expect(call(t, t.owner, 'roadmap.renamePhase', 'rph_gone', 'x')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('take their items and steps with them', async () => {
    expect((await call(t, t.owner, 'roadmap.removePhase', 'rph_1')).map((p) => p.id)).toEqual(['rph_2', 'rph_3'])
    expect(t.db.one("SELECT 1 FROM roadmap_items WHERE phase_id = 'rph_1'")).toBeUndefined()
    expect(t.db.one("SELECT 1 FROM roadmap_steps WHERE item_id = 'rit_1'")).toBeUndefined()
    await expect(call(t, t.owner, 'roadmap.removePhase', 'rph_1')).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('items', () => {
  it('are added, changed and deleted', async () => {
    await call(t, t.owner, 'roadmap.addItem', input({ description: ' Easier on the eyes. ', status: 'in_review', plannedDate: '2027-02-28', steps: [{ id: null, title: ' Pick colours ' }] }))
    const item = await find('Dark mode')
    expect(item).toMatchObject({ description: 'Easier on the eyes.', status: 'in_review', plannedDate: '2027-02-28', steps: [{ title: 'Pick colours', done: false }] })
    await call(t, t.owner, 'roadmap.updateItem', item.id, { status: 'complete', plannedDate: null })
    expect(await find('Dark mode')).toEqual({ ...item, status: 'complete', plannedDate: null })
    await call(t, t.owner, 'roadmap.removeItem', item.id)
    expect(await find('Dark mode')).toBeUndefined()
  })

  it('keep what is done when their steps are edited', async () => {
    await call(t, t.owner, 'roadmap.setStepDone', 'rst_1_2', true)
    await call(t, t.owner, 'roadmap.updateItem', 'rit_1', { steps: [{ id: 'rst_1_2', title: 'Approve it' }, { id: null, title: 'Celebrate' }, { id: 'rst_1_1', title: 'Design the new app' }] })
    expect((await find('App redesign')).steps.map((s) => [s.title, s.done])).toEqual([['Approve it', true], ['Celebrate', false], ['Design the new app', false]])
  })

  it('never take over a step of another item, or use one twice', async () => {
    const other = (await find('Role management')).steps
    await call(t, t.owner, 'roadmap.updateItem', 'rit_1', { steps: [{ id: 'rst_2_1', title: 'Mine' }, { id: 'rst_1_1', title: 'A' }, { id: 'rst_1_1', title: 'B' }] })
    expect((await find('Role management')).steps).toEqual(other)
    const { steps } = await find('App redesign')
    expect(steps.map((s) => s.title)).toEqual(['Mine', 'A', 'B'])
    expect(new Set(steps.map((s) => s.id)).size).toBe(3)
  })

  it('move within their phase, and to the end of another', async () => {
    const order = async (phase: number) => (await roadmap())[phase]!.items.map((i) => i.id)
    await call(t, t.owner, 'roadmap.moveItem', 'rit_1', 2)
    expect(await order(0)).toEqual(['rit_2', 'rit_3', 'rit_1', 'rit_4', 'rit_5'])
    await call(t, t.owner, 'roadmap.updateItem', 'rit_2', { phaseId: 'rph_2' })
    expect([await order(0), await order(1)]).toEqual([['rit_3', 'rit_1', 'rit_4', 'rit_5'], ['rit_6', 'rit_7', 'rit_2']])
    // The same phase again changes nothing.
    await call(t, t.owner, 'roadmap.updateItem', 'rit_6', { phaseId: 'rph_2' })
    expect(await order(1)).toEqual(['rit_6', 'rit_7', 'rit_2'])
  })

  it('refuse what can’t be right, and change nothing then', async () => {
    const before = await roadmap()
    await expect(call(t, t.owner, 'roadmap.addItem', input({ title: ' ' }))).rejects.toMatchObject({ fields: { title: 'Enter a title.' } })
    await expect(call(t, t.owner, 'roadmap.addItem', input({ plannedDate: '2027-02-30' }))).rejects.toMatchObject({ code: 'invalid' })
    await expect(call(t, t.owner, 'roadmap.addItem', input({ phaseId: 'rph_gone' }))).rejects.toMatchObject({ code: 'not_found' })
    await expect(call(t, t.owner, 'roadmap.updateItem', 'rit_1', { title: 'New', steps: [{ id: null, title: ' ' }] })).rejects.toMatchObject({ fields: { steps: 'Enter a title for every step.' } })
    await expect(call(t, t.owner, 'roadmap.updateItem', 'rit_gone', { title: 'New' })).rejects.toMatchObject({ code: 'not_found' })
    await expect(call(t, t.owner, 'roadmap.setStepDone', 'rst_gone', true)).rejects.toMatchObject({ code: 'not_found' })
    expect(await roadmap()).toEqual(before)
  })
})
