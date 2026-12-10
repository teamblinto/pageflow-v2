import { isImage, isList, type ImageValue, type PageContent, type ScalarSlotValue, type SlotDef, type SlotValue, type TemplateVersion } from '@pageflow/shared'
import { slotValue } from '@pageflow/shared/rpc'
import { z } from 'zod'
import { ToolError } from '../contract'
import type { Detail } from './details'
import { clip } from './text'

/** Page content as the model reads and writes it. The rules themselves are in the projects service. */

export type PageRules = Pick<TemplateVersion, 'manifest' | 'sample'>

// ── The template's own pictures ───────────────────────────────────────────

/*
 * They are inside the template as data, often a hundred kilobytes each. The model reads and
 * writes `template`, or `template:2` for the picture of the second sample item in a list.
 */
const OWN = /^template(?::(\d+))?$/
const samplePictures = (sample: PageContent, slot: string, field: string | null): string[] => {
  const value = sample.slots[slot]
  if (field === null) return isImage(value) ? [value.src] : []
  return isList(value) ? value.map((item) => item[field]).map((v) => (isImage(v) ? v.src : '')) : []
}
type Place = [slot: string, field: string | null]
const short = (sample: PageContent, [slot, field]: Place, image: ImageValue): ImageValue => {
  if (!image.src.startsWith('data:')) return image
  const at = samplePictures(sample, slot, field).indexOf(image.src)
  return { ...image, src: field === null || at < 0 ? 'template' : `template:${at + 1}` }
}
const full = (sample: PageContent, [slot, field]: Place, image: ImageValue): ImageValue => {
  const own = OWN.exec(image.src)
  // One that doesn't exist stays as it is, and the service refuses it.
  return { ...image, src: (own && samplePictures(sample, slot, field)[Number(own[1] ?? 1) - 1]) || image.src }
}
/** Applies `fn` to every picture in a value. */
function withPictures(slot: string, value: SlotValue, fn: (place: Place, image: ImageValue) => ImageValue): SlotValue {
  if (isList(value)) return value.map((item) => Object.fromEntries(Object.entries(item).map(([field, v]) => [field, isImage(v) ? fn([slot, field], v) : v])))
  return isImage(value) ? fn([slot, null], value) : value
}

// ── Reading ───────────────────────────────────────────────────────────────

function ruleOf(def: SlotDef): string {
  if (def.type === 'list') return `list of ${def.minItems ?? 0} to ${def.maxItems ?? 'any number of'} items, each with ${(def.fields ?? []).map((f) => `${f.key} (${ruleOf(f)})`).join(', ')}`
  return def.maxLength ? `${def.type}, up to ${def.maxLength} characters` : def.type
}
const MAX_SAMPLE = 240

/** Every place of a page with its rule, the template's sample and what is there now. One line each. */
export function pageLines({ manifest, sample }: PageRules, content: PageContent | null): string[] {
  const json = (slot: string, value: SlotValue | undefined) => JSON.stringify(value === undefined ? null : withPictures(slot, value, (place, image) => short(sample, place, image)))
  const slotLine = (def: SlotDef) => {
    const own = json(def.key, sample.slots[def.key])
    const now = content && json(def.key, content.slots[def.key])
    const values = now === null ? `Sample: ${own}` : now === own ? `Now, same as the sample: ${now}` : `Now: ${now} Sample: ${def.type === 'list' ? 'a list' : clip(own, MAX_SAMPLE)}`
    return `- ${def.key} (${def.label}): ${ruleOf(def)}. ${values}`
  }
  const slotsOf = (section: string | null) => manifest.slots.filter((d) => d.section === section).map(slotLine)
  return [
    ...manifest.variables.map((v) => `Theme ${v.name} (${v.label}): now ${content?.variables[v.name] ?? v.default}. Allowed: ${v.options.join(' | ')}`),
    ...(slotsOf(null).length ? ['Page details', ...slotsOf(null)] : []),
    ...manifest.sections.flatMap((section) => [
      `Section ${section.key} (${section.label}): ${section.optional ? `optional, ${content?.hiddenSections.includes(section.key) ? 'hidden' : 'shown'} now` : 'always shown'}`,
      ...slotsOf(section.key),
    ]),
  ]
}

// ── Writing ───────────────────────────────────────────────────────────────

const keys = z.array(z.string().min(1).max(120)).max(200).optional()
/** Only what changes. The same for both kinds of conversation. */
export const changeInput = {
  slots: z.record(z.string().min(1).max(200), slotValue).optional().describe('Slot name → new value. text and rich: a string. image: {src, alt}. link: {href}. list: all its items. One field of an existing item: "features.items[0].name", counted from 0.'),
  hide: keys.describe('Optional sections to hide'),
  show: keys.describe('Hidden sections to show again'),
  theme: z.record(z.string().min(1).max(120), z.string().max(200)).optional().describe('Theme name → one of its allowed values'),
}
export type PageChange = z.infer<z.ZodObject<typeof changeInput>>

const ITEM_FIELD = /^(.+)\[(\d+)\]\.(.+)$/

/** The content with a change put in. Names that don't exist are kept, so the service reports them with everything else. */
export function applyChange({ manifest, sample }: PageRules, base: PageContent, change: PageChange): PageContent {
  const unknown = change.show?.find((key) => !manifest.sections.some((section) => section.key === key))
  if (unknown !== undefined) throw new ToolError(`The template has no section “${unknown}”.`)
  const slots = new Map(Object.entries(base.slots))
  for (const [key, value] of Object.entries(change.slots ?? {})) {
    const [, list = '', index, field = ''] = ITEM_FIELD.exec(key) ?? []
    const items = slots.get(list)
    const item = items && isList(items) ? items[Number(index)] : undefined
    if (items && isList(items) && item && !isList(value)) {
      const next: ScalarSlotValue = isImage(value) ? full(sample, [list, field], value) : value
      slots.set(list, items.map((old) => (old === item ? { ...old, [field]: next } : old)))
    } else slots.set(key, withPictures(key, value, (place, image) => full(sample, place, image)))
  }
  return {
    slots: Object.fromEntries(slots),
    hiddenSections: [...new Set([...base.hiddenSections.filter((key) => !change.show?.includes(key)), ...(change.hide ?? [])])],
    variables: { ...base.variables, ...change.theme },
  }
}

const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b)
export interface Difference {
  /** Names of sections and style options, for people. */
  changed: string[]
  /** The first section that changed, so the preview can follow. */
  section: string | null
  /** How many places. */
  count: number
}
/** What a person would say has changed between two versions of a page. */
export function difference({ manifest }: Pick<PageRules, 'manifest'>, before: PageContent, after: PageContent): Difference {
  const slots = manifest.slots.filter((d) => differs(before.slots[d.key], after.slots[d.key]))
  const hidden = (content: PageContent, key: string) => content.hiddenSections.includes(key)
  const toggled = manifest.sections.filter((section) => hidden(before, section.key) !== hidden(after, section.key))
  const sections = manifest.sections.filter((section) => toggled.includes(section) || slots.some((d) => d.section === section.key))
  const variables = manifest.variables.filter((v) => (before.variables[v.name] ?? v.default) !== (after.variables[v.name] ?? v.default))
  return {
    changed: [...sections.map((section) => section.label), ...(slots.some((d) => d.section === null) ? ['Page details'] : []), ...variables.map((v) => v.label)],
    section: sections.find((section) => !hidden(after, section.key))?.key ?? null,
    count: slots.length + toggled.length + variables.length,
  }
}

const scalarText = (value: ScalarSlotValue) => (typeof value === 'string' ? value : isImage(value) ? `${value.src}\nAlt text: ${value.alt || '(none)'}` : value.href)
const valueText = (value: SlotValue) =>
  isList(value) ? value.map((item, i) => [`Item ${i + 1}`, ...Object.entries(item).map(([field, v]) => `${field}: ${scalarText(v)}`)].join('\n')).join('\n\n') : scalarText(value)

/** For the question before a change: each new value as it was sent, and what it replaces. */
export function changeDetails({ sample, manifest }: PageRules, content: PageContent | null, change: PageChange): Detail[] {
  const base = content ?? sample
  const now = (key: string): string => {
    const [, list = '', index, field = ''] = ITEM_FIELD.exec(key) ?? []
    const items = base.slots[list]
    const item = items && isList(items) ? items[Number(index)]?.[field] : undefined
    if (item !== undefined) return valueText(isImage(item) ? short(sample, [list, field], item) : item)
    const value = base.slots[key]
    return value === undefined ? '' : valueText(withPictures(key, value, (place, image) => short(sample, place, image)))
  }
  return [
    ...Object.entries(change.slots ?? {}).map(([key, value]) => ({ label: key, value: valueText(value), before: now(key) })),
    ...(change.hide?.length ? [{ label: 'Hide', value: change.hide.join(', ') }] : []),
    ...(change.show?.length ? [{ label: 'Show', value: change.show.join(', ') }] : []),
    ...Object.entries(change.theme ?? {}).map(([name, value]) => ({ label: name, value, before: base.variables[name] ?? manifest.variables.find((v) => v.name === name)?.default ?? '' })),
  ]
}
