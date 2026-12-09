import type { ImageValue, LinkValue, ListItemValue, PageContent, SlotDef, SlotManifest, SlotValue } from '../types'
import { cleanText, isSafeImage, isSafeLink, textOf, toFragment, walk } from './dom'

export { isSafeLink }

export const isImage = (v: unknown): v is ImageValue => typeof v === 'object' && v !== null && 'src' in v
export const isLink = (v: unknown): v is LinkValue => typeof v === 'object' && v !== null && 'href' in v
export const isList = (v: unknown): v is ListItemValue[] => Array.isArray(v)

export interface ContentIssue {
  /** Slot key, or `key[2].field` inside a list. */
  path: string
  message: string
}

/** Tags and link addresses that may come on top of the text itself. */
const MAX_FORMATTING = 6000

/** What a visitor sees of rich text. A line break takes room like a character does. */
function visibleText(html: string): string {
  const fragment = toFragment(html)
  let breaks = 0
  walk(fragment, (el) => void (el.tagName === 'br' && breaks++))
  const text = cleanText(textOf(fragment))
  return text && text + '\n'.repeat(breaks)
}

/** True when a slot isn't on the page at all. One name can be used in several sections. */
export const isHiddenSlot = (def: SlotDef, content: Pick<PageContent, 'hiddenSections'>): boolean =>
  [def.section, ...(def.alsoIn ?? [])].every((section) => section !== null && content.hiddenSections.includes(section))

function checkSlot(def: SlotDef, value: SlotValue | undefined, path: string): ContentIssue[] {
  const issue = (message: string): ContentIssue[] => [{ path, message }]
  switch (def.type) {
    case 'text':
    case 'rich': {
      if (typeof value !== 'string') return issue(`${def.label} must be text.`)
      // Checked before anything reads it as HTML, which takes far longer than its length suggests.
      if (def.type === 'rich' && value.length > (def.maxLength ?? 0) + MAX_FORMATTING) return issue(`${def.label} has too much formatting.`)
      const visible = def.type === 'rich' ? visibleText(value) : value
      const { length } = visible
      if (def.required && !visible.trim()) return issue(`${def.label} is empty.`)
      if (def.maxLength && length > def.maxLength) return issue(`${def.label} is ${length} characters. The limit is ${def.maxLength}.`)
      return []
    }
    case 'image':
      if (!isImage(value)) return issue(`${def.label} must be an image.`)
      if (!isSafeImage(value.src)) return issue(`${def.label} needs an uploaded image.`)
      return []
    case 'link':
      if (!isLink(value)) return issue(`${def.label} must be a link.`)
      if (!isSafeLink(value.href)) return issue(`${def.label} must start with https://, mailto:, tel: or #.`)
      return []
    case 'list': {
      if (!isList(value)) return issue(`${def.label} must be a list.`)
      if (def.minItems && value.length < def.minItems) return issue(`${def.label} needs at least ${def.minItems} items.`)
      if (def.maxItems && value.length > def.maxItems) return issue(`${def.label} allows up to ${def.maxItems} items.`)
      return value.flatMap((item, i) => [
        ...Object.keys(item)
          .filter((key) => !def.fields?.some((field) => field.key === key))
          .map((key) => ({ path: `${path}[${i}].${key}`, message: `Items in ${def.label} have no “${key}”.` })),
        ...(def.fields ?? []).flatMap((field) => checkSlot(field, item[field.key], `${path}[${i}].${field.key}`)),
      ])
    }
  }
}

/** The write check from the architecture: names, types, lengths, counts and URL schemes. */
export function validateContent(manifest: SlotManifest, content: PageContent): ContentIssue[] {
  const issues: ContentIssue[] = []
  const known = new Set(manifest.slots.map((s) => s.key))
  for (const key of Object.keys(content.slots)) if (!known.has(key)) issues.push({ path: key, message: `The template has no slot “${key}”.` })
  for (const def of manifest.slots) {
    if (isHiddenSlot(def, content)) continue
    issues.push(...checkSlot(def, content.slots[def.key], def.key))
  }
  for (const key of content.hiddenSections) {
    const section = manifest.sections.find((s) => s.key === key)
    if (!section?.optional) issues.push({ path: key, message: `“${section?.label ?? key}” can’t be hidden.` })
  }
  for (const [name, value] of Object.entries(content.variables)) {
    const def = manifest.variables.find((v) => v.name === name)
    if (!def) issues.push({ path: name, message: `The template has no style option “${name}”.` })
    else if (!def.options.includes(value) && value !== def.default) issues.push({ path: name, message: `${def.label} can’t be “${value}”.` })
  }
  return issues
}

/** Keeps what still fits when a project moves to another template version. */
export function adaptContent(manifest: SlotManifest, sample: PageContent, previous: PageContent): PageContent {
  const slots: PageContent['slots'] = {}
  for (const def of manifest.slots) {
    const old = previous.slots[def.key]
    slots[def.key] = old !== undefined && checkSlot(def, old, def.key).length === 0 ? old : (sample.slots[def.key] ?? '')
  }
  return {
    slots,
    hiddenSections: previous.hiddenSections.filter((key) => manifest.sections.some((s) => s.key === key && s.optional)),
    variables: Object.fromEntries(
      manifest.variables.map((v) => {
        const old = previous.variables[v.name]
        return [v.name, old !== undefined && v.options.includes(old) ? old : v.default]
      }),
    ),
  }
}

/** A slot's plain text, or an empty string for images, links, lists and missing slots. */
export const slotText = (value: SlotValue | undefined): string => (typeof value === 'string' ? value : '')
