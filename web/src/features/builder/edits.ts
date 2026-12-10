import { MAX, validateContent, type ContentIssue, type PageContent, type SlotManifest, type SlotValue } from '@pageflow/shared'

/**
 * Unsaved changes as an overlay on the saved page. Because only touched keys are
 * kept, someone else's change to another field never collides with typed text.
 */
export interface Edits {
  slots: Record<string, SlotValue>
  hidden: Record<string, boolean>
  variables: Record<string, string>
}
export const noEdits: Edits = { slots: {}, hidden: {}, variables: {} }

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)
const filter = <T>(record: Record<string, T>, keep: (key: string, value: T) => boolean): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([key, value]) => keep(key, value)))

export const hasEdits = (edits: Edits) => [edits.slots, edits.hidden, edits.variables].some((r) => Object.keys(r).length > 0)

export const mergeEdits = (edits: Edits, patch: Partial<Edits>): Edits => ({
  slots: { ...edits.slots, ...patch.slots },
  hidden: { ...edits.hidden, ...patch.hidden },
  variables: { ...edits.variables, ...patch.variables },
})

export function applyEdits(content: PageContent, edits: Edits): PageContent {
  if (!hasEdits(edits)) return content
  return {
    slots: { ...content.slots, ...edits.slots },
    hiddenSections: [...content.hiddenSections.filter((key) => edits.hidden[key] !== false), ...Object.keys(edits.hidden).filter((key) => edits.hidden[key] && !content.hiddenSections.includes(key))],
    variables: { ...content.variables, ...edits.variables },
  }
}

/** What is left after `saved` reached the server. Anything typed since then stays. */
export const withoutSaved = (edits: Edits, saved: Edits): Edits => ({
  slots: filter(edits.slots, (key, value) => !(key in saved.slots && same(value, saved.slots[key]))),
  hidden: filter(edits.hidden, (key, value) => saved.hidden[key] !== value),
  variables: filter(edits.variables, (key, value) => saved.variables[key] !== value),
})

export const slotOfPath = (path: string) => path.replace(/\[.*$/, '')

/** Splits off fields that break a rule, so one unfinished field doesn't hold back the rest. */
export function checkEdits(manifest: SlotManifest, content: PageContent, edits: Edits): { issues: ContentIssue[]; valid: Edits } {
  const issues = validateContent(manifest, applyEdits(content, edits))
  const broken = new Set(issues.map((i) => slotOfPath(i.path)))
  return { issues, valid: { ...edits, slots: filter(edits.slots, (key) => !broken.has(key)) } }
}

/** Touched fields that somebody else changed to something different since `base`. */
export function collisions(edits: Edits, base: PageContent, current: PageContent): string[] {
  if (base === current) return []
  const moved = (mine: unknown, before: unknown, now: unknown) => !same(before, now) && !same(mine, now)
  return [
    ...Object.entries(edits.slots).filter(([key, value]) => moved(value, base.slots[key], current.slots[key])),
    ...Object.entries(edits.hidden).filter(([key, value]) => moved(value, base.hiddenSections.includes(key), current.hiddenSections.includes(key))),
    ...Object.entries(edits.variables).filter(([key, value]) => moved(value, base.variables[key], current.variables[key])),
  ].map(([key]) => key)
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)
/** "A, B and 12 more", with as many names as fit. */
function listNames(names: string[], max: number): string {
  let text = names.join(', ')
  for (let shown = names.length - 1; text.length > max && shown > 0; shown--) text = `${names.slice(0, shown).join(', ')} and ${names.length - shown} more`
  return cut(text, max)
}

/** One line for the history, for example "Edited Hero, Services". */
export function describeEdits(manifest: SlotManifest, edits: Edits): string {
  const label = (key: string | null | undefined) => manifest.sections.find((s) => s.key === key)?.label ?? 'page details'
  const touched = new Set(Object.keys(edits.slots).map((key) => label(manifest.slots.find((s) => s.key === key)?.section)))
  if (Object.keys(edits.variables).length) touched.add('style')
  const toggled = Object.entries(edits.hidden).map(([key, hidden]) => ({ name: label(key), hidden }))
  const [first] = toggled
  if (touched.size === 0 && toggled.length === 1 && first) return cut(`${first.hidden ? 'Hid' : 'Showed'} ${first.name}`, MAX.revisionSummary)
  for (const { name } of toggled) touched.add(name)
  return `Edited ${listNames([...touched], MAX.revisionSummary - 'Edited '.length)}`
}
