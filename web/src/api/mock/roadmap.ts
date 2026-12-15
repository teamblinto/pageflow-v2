import { ApiError, type ApiClient, type Id, type RoadmapItem, type RoadmapItemInput, type RoadmapPhase, type RoadmapStatus } from '@pageflow/shared'
import { uid } from './services'

type Write = (fn: (phases: RoadmapPhase[]) => void) => Promise<RoadmapPhase[]>

const missing = (what: string) => new ApiError('not_found', `This ${what} doesn’t exist or was deleted.`)
function titled(title: string): string {
  if (!title.trim()) throw new ApiError('invalid', 'Enter a title.', { title: 'Enter a title.' })
  return title.trim()
}
function requirePhase(phases: RoadmapPhase[], id: Id): RoadmapPhase {
  const phase = phases.find((p) => p.id === id)
  if (!phase) throw missing('phase')
  return phase
}
function requireItem(phases: RoadmapPhase[], id: Id): { phase: RoadmapPhase; item: RoadmapItem } {
  for (const phase of phases) {
    const item = phase.items.find((i) => i.id === id)
    if (item) return { phase, item }
  }
  throw missing('item')
}
function move<T extends { id: Id }>(list: T[], id: Id, to: number): void {
  const [moved] = list.splice(list.findIndex((each) => each.id === id), 1)
  if (moved) list.splice(to, 0, moved)
}
const stepsOf = (input: RoadmapItemInput['steps'], known: RoadmapItem['steps']) =>
  input.map(({ id, title }) => ({ id: id ?? uid('rst'), title: titled(title), done: known.some((s) => s.id === id && s.done) }))

export const mockRoadmap = (get: ApiClient['roadmap']['get'], write: Write): ApiClient['roadmap'] => ({
  get,
  addPhase: (title) => write((phases) => void phases.push({ id: uid('rph'), title: titled(title), items: [] })),
  renamePhase: (id, title) => write((phases) => void (requirePhase(phases, id).title = titled(title))),
  movePhase: (id, to) => write((phases) => (requirePhase(phases, id), move(phases, id, to))),
  removePhase: (id) => write((phases) => void phases.splice(phases.indexOf(requirePhase(phases, id)), 1)),
  addItem: ({ phaseId, steps, ...input }) => write((phases) => void requirePhase(phases, phaseId).items.push({ ...input, id: uid('rit'), title: titled(input.title), steps: stepsOf(steps, []) })),
  updateItem: (id, { phaseId, steps, ...patch }) =>
    write((phases) => {
      const { phase, item } = requireItem(phases, id)
      Object.assign(item, patch, { title: titled(patch.title ?? item.title) }, steps && { steps: stepsOf(steps, item.steps) })
      if (phaseId === undefined || phaseId === phase.id) return
      requirePhase(phases, phaseId).items.push(item)
      phase.items.splice(phase.items.indexOf(item), 1)
    }),
  moveItem: (id, to) => write((phases) => move(requireItem(phases, id).phase.items, id, to)),
  removeItem: (id) =>
    write((phases) => {
      const { phase, item } = requireItem(phases, id)
      phase.items.splice(phase.items.indexOf(item), 1)
    }),
  setStepDone: (id, done) =>
    write((phases) => {
      const step = phases.flatMap((p) => p.items.flatMap((i) => i.steps)).find((s) => s.id === id)
      if (!step) throw missing('step')
      step.done = done
    }),
})

/** Something in every status, so both views have work to show. */
export function seedRoadmap(): RoadmapPhase[] {
  const item = (id: string, title: string, description: string, status: RoadmapStatus, plannedDate: string | null, done: number, steps: string[]): RoadmapItem => ({
    id: `rit_${id}`,
    title,
    description,
    status,
    plannedDate,
    steps: steps.map((step, i) => ({ id: `rst_${id}_${i + 1}`, title: step, done: i < done })),
  })
  const connect = ['Agree what the connection should do', 'Build the connection', 'Test and release it']
  return [
    {
      id: 'rph_1',
      title: 'Phase 1: Redesign, role management and export',
      items: [
        item('redesign', 'App redesign', 'We will first redesign the current app. Once the new design is ready, we will develop it.', 'complete', '2026-11-30', 3, ['Design the new app', 'Approve the new design', 'Develop the new design']),
        item('roles', 'Role management', 'Each person on the team will have a role: Owner, Editor or Viewer.', 'in_review', '2027-01-15', 2, ['Add the Owner, Editor and Viewer roles', 'Limit what each role can see and change', 'Choose a role when inviting someone, and change it later']),
        item('emails', 'Form emails', 'Your team will get an email when someone fills in a form.', 'in_progress', null, 1, ['Email the team when someone fills in a form', 'Send an optional confirmation email']),
      ],
    },
    {
      id: 'rph_2',
      title: 'Phase 2: AI workflows and WordPress',
      items: [item('wordpress', 'WordPress integration', 'You can connect your WordPress site and send pages to it as drafts.', 'design_preview', null, 0, ['Connect a WordPress site', 'Send pages as drafts'])],
    },
    { id: 'rph_3', title: 'Phase 3: More integrations', items: [item('shopify', 'Shopify', 'We will connect Pageflow with Shopify.', 'not_started', null, 0, connect), item('webflow', 'Webflow', '', 'not_started', null, 0, [])] },
  ]
}
