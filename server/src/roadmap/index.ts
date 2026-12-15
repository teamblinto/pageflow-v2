import { MAX, type Id, type RoadmapItemInput, type RoadmapPhase, type RoadmapStatus } from '@pageflow/shared'
import { requiredLine } from '../auth/fields'
import { assertOwner, type Actor } from '../http/context'
import { invalid, notFound } from '../http/errors'
import type { Services } from '../services'
import { newId } from '../util'

interface PhaseRow {
  id: Id
  title: string
}
interface ItemRow {
  id: Id
  phase_id: Id
  title: string
  description: string
  status: RoadmapStatus
  planned_date: string | null
}
interface StepRow {
  id: Id
  item_id: Id
  title: string
  done: number
}
type Table = 'roadmap_phases' | 'roadmap_items'

const titleOf = (value: string) => requiredLine(value, 'title', 'Enter a title.', MAX.roadmapTitle)

export function createRoadmap(s: Services): Services['roadmap'] {
  const { db, bus, audit } = s

  function view(): RoadmapPhase[] {
    const steps = Map.groupBy(db.all<StepRow>('SELECT * FROM roadmap_steps ORDER BY position'), (step) => step.item_id)
    const items = Map.groupBy(db.all<ItemRow>('SELECT * FROM roadmap_items ORDER BY position'), (item) => item.phase_id)
    return db.all<PhaseRow>('SELECT * FROM roadmap_phases ORDER BY position').map(({ id, title }) => ({
      id,
      title,
      items: (items.get(id) ?? []).map((item) => ({
        id: item.id,
        title: item.title,
        description: item.description,
        status: item.status,
        plannedDate: item.planned_date,
        steps: (steps.get(item.id) ?? []).map((step) => ({ id: step.id, title: step.title, done: step.done === 1 })),
      })),
    }))
  }
  /** Every change: owner only, all or nothing, announced, and answered with the new roadmap. */
  function change(actor: Actor, fn: () => void): RoadmapPhase[] {
    assertOwner(actor)
    return db.tx(() => {
      fn()
      bus.change('roadmap')
      return view()
    })
  }
  const requirePhase = (id: Id): PhaseRow => {
    const row = db.one<PhaseRow>('SELECT * FROM roadmap_phases WHERE id = ?', id)
    if (!row) throw notFound('phase')
    return row
  }
  const requireItem = (id: Id): ItemRow => {
    const row = db.one<ItemRow>('SELECT * FROM roadmap_items WHERE id = ?', id)
    if (!row) throw notFound('item')
    return row
  }
  const phaseIds = () => db.all<{ id: Id }>('SELECT id FROM roadmap_phases ORDER BY position').map((r) => r.id)
  const itemIds = (phaseId: Id) => db.all<{ id: Id }>('SELECT id FROM roadmap_items WHERE phase_id = ? ORDER BY position', phaseId).map((r) => r.id)

  /** Deleting leaves gaps, so the next place is after the last one and not the number of rows. */
  const nextPhase = () => db.one<{ n: number }>('SELECT coalesce(max(position) + 1, 0) AS n FROM roadmap_phases')!.n
  const nextItem = (phaseId: Id) => db.one<{ n: number }>('SELECT coalesce(max(position) + 1, 0) AS n FROM roadmap_items WHERE phase_id = ?', phaseId)!.n

  function move(table: Table, ids: Id[], id: Id, to: number): void {
    const order = ids.filter((other) => other !== id)
    order.splice(to, 0, id)
    order.forEach((each, position) => db.run(`UPDATE ${table} SET position = ? WHERE id = ?`, position, each))
  }
  function saveSteps(itemId: Id, steps: RoadmapItemInput['steps']): void {
    const done = new Map(db.all<StepRow>('SELECT * FROM roadmap_steps WHERE item_id = ?', itemId).map((step) => [step.id, step.done]))
    db.run('DELETE FROM roadmap_steps WHERE item_id = ?', itemId)
    steps.forEach((step, position) => {
      const title = requiredLine(step.title, 'steps', 'Enter a title for every step.', MAX.roadmapStep)
      const known = step.id !== null && done.has(step.id) ? step.id : null
      db.insert('roadmap_steps', { id: known ?? newId('rst'), item_id: itemId, position, title, done: known ? done.get(known)! : 0 })
      if (known) done.delete(known)
    })
  }
  function columns(patch: Partial<RoadmapItemInput>) {
    const description = patch.description?.trim()
    if (description && description.length > MAX.roadmapDescription) throw invalid({ description: `Use at most ${MAX.roadmapDescription} characters.` })
    return {
      ...(patch.title === undefined ? {} : { title: titleOf(patch.title) }),
      ...(description === undefined ? {} : { description }),
      ...(patch.status === undefined ? {} : { status: patch.status }),
      ...(patch.plannedDate === undefined ? {} : { planned_date: patch.plannedDate }),
    }
  }

  return {
    get: view,

    addPhase: (actor, title) => change(actor, () => db.insert('roadmap_phases', { id: newId('rph'), position: nextPhase(), title: titleOf(title) })),
    renamePhase: (actor, id, title) =>
      change(actor, () => {
        requirePhase(id)
        db.run('UPDATE roadmap_phases SET title = ? WHERE id = ?', titleOf(title), id)
      }),
    movePhase: (actor, id, to) =>
      change(actor, () => {
        requirePhase(id)
        move('roadmap_phases', phaseIds(), id, to)
      }),
    removePhase: (actor, id) =>
      change(actor, () => {
        const { title } = requirePhase(id)
        db.run('DELETE FROM roadmap_phases WHERE id = ?', id)
        audit.record(actor.userId, 'roadmap.phase_deleted', { kind: 'roadmap_phase', id }, { title })
      }),

    addItem: (actor, input) =>
      change(actor, () => {
        requirePhase(input.phaseId)
        const id = newId('rit')
        db.insert('roadmap_items', { id, phase_id: input.phaseId, position: nextItem(input.phaseId), ...columns(input) })
        saveSteps(id, input.steps)
      }),
    updateItem: (actor, id, patch) =>
      change(actor, () => {
        const row = requireItem(id)
        const next = { ...row, ...columns(patch) }
        db.run('UPDATE roadmap_items SET title = ?, description = ?, status = ?, planned_date = ? WHERE id = ?', next.title, next.description, next.status, next.planned_date, id)
        if (patch.phaseId !== undefined && patch.phaseId !== row.phase_id) {
          requirePhase(patch.phaseId)
          db.run('UPDATE roadmap_items SET phase_id = ?, position = ? WHERE id = ?', patch.phaseId, nextItem(patch.phaseId), id)
        }
        if (patch.steps) saveSteps(id, patch.steps)
      }),
    moveItem: (actor, id, to) => change(actor, () => move('roadmap_items', itemIds(requireItem(id).phase_id), id, to)),
    removeItem: (actor, id) =>
      change(actor, () => {
        const { title } = requireItem(id)
        db.run('DELETE FROM roadmap_items WHERE id = ?', id)
        audit.record(actor.userId, 'roadmap.item_deleted', { kind: 'roadmap_item', id }, { title })
      }),
    setStepDone: (actor, id, done) =>
      change(actor, () => {
        if (db.run('UPDATE roadmap_steps SET done = ? WHERE id = ?', done, id) === 0) throw notFound('step')
      }),
  }
}
