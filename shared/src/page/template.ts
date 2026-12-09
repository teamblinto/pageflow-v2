import type {
  ListItemValue,
  PageContent,
  ScalarSlotValue,
  SectionDef,
  SlotDef,
  SlotManifest,
  StyleVariable,
  TemplateFileName,
  TemplateFiles,
  TemplateIssue,
} from '../types'
import { attr, cleanText, elementsOf, find, parseDocument, setChildren, textOf, toFragment, toHtml, walk } from './dom'
import type { Element } from './dom'

export const SLOT_ATTRS = {
  text: 'data-pf-text',
  rich: 'data-pf-rich',
  image: 'data-pf-image',
  link: 'data-pf-link',
  content: 'data-pf-content',
  list: 'data-pf-list',
} as const

const KNOWN_ATTRS = new Set<string>([
  ...Object.values(SLOT_ATTRS),
  'data-pf-section',
  'data-pf-optional',
  'data-pf-max',
  'data-pf-min',
  'data-pf-max-items',
  'data-pf-label',
  'data-pf-var',
  'data-pf-type',
  'data-pf-options',
])

/** "features.items" → "Features items" */
export function humanize(key: string): string {
  const words = key.replace(/[._-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const toNumber = (value: string | null) => {
  const n = value === null ? NaN : Number(value)
  return Number.isFinite(n) ? n : undefined
}

export const splitOptions = (value: string | null) =>
  (value ?? '').split(/[|,](?![^(]*\))/).map((s) => s.trim()).filter(Boolean)

function labelFor(key: string, section: string | null): string {
  const short = section && key.startsWith(`${section}.`) ? key.slice(section.length + 1) : key
  return humanize(short)
}

/** Scalar slots declared on one element, with the element's own sample value. */
export function scalarSlots(el: Element, section: string | null): { def: SlotDef; sample: ScalarSlotValue }[] {
  const found: { def: SlotDef; sample: ScalarSlotValue }[] = []
  const add = (key: string | null, type: SlotDef['type'], sample: ScalarSlotValue) => {
    if (!key) return
    const label = attr(el, 'data-pf-label')
    found.push({
      def: {
        key,
        type,
        // A shared label belongs to the text; a link on the same element says so.
        label: label ? (type === 'link' && attr(el, SLOT_ATTRS.text) ? `${label} link` : label) : labelFor(key, section),
        section,
        required: true,
        ...(type === 'text' || type === 'rich' ? { maxLength: toNumber(attr(el, 'data-pf-max')) ?? 300 } : {}),
      },
      sample,
    })
  }
  add(attr(el, SLOT_ATTRS.text), 'text', cleanText(textOf(el)))
  add(attr(el, SLOT_ATTRS.content), 'text', attr(el, 'content') ?? '')
  add(attr(el, SLOT_ATTRS.rich), 'rich', cleanText(toHtml(el)))
  add(attr(el, SLOT_ATTRS.image), 'image', { src: attr(el, 'src') ?? '', alt: attr(el, 'alt') ?? '' })
  add(attr(el, SLOT_ATTRS.link), 'link', { href: attr(el, 'href') ?? '#' })
  return found
}

function readItem(item: Element): { fields: SlotDef[]; value: ListItemValue } {
  const fields: SlotDef[] = []
  const value: ListItemValue = {}
  const take = (el: Element) => {
    for (const { def, sample } of scalarSlots(el, null)) {
      if (!fields.some((f) => f.key === def.key)) fields.push(def)
      value[def.key] = sample
    }
  }
  take(item)
  walk(item, take)
  return { fields, value }
}

export function readTemplate(html: string): { manifest: SlotManifest; sample: PageContent } {
  const doc = parseDocument(html)
  const sections: SectionDef[] = []
  const slots: SlotDef[] = []
  const variables: StyleVariable[] = []
  const sample: PageContent = { slots: {}, hiddenSections: [], variables: {} }

  const visit = (el: Element, section: string | null): void => {
    const variable = attr(el, 'data-pf-var')
    if (variable) {
      const value = attr(el, 'content') ?? ''
      variables.push({
        name: variable,
        label: attr(el, 'data-pf-label') ?? humanize(variable.replace(/^--/, '')),
        type: attr(el, 'data-pf-type') === 'choice' ? 'choice' : 'color',
        options: splitOptions(attr(el, 'data-pf-options')),
        default: value,
      })
      sample.variables[variable] = value
      return
    }
    const ownSection = attr(el, 'data-pf-section')
    if (ownSection) {
      section = ownSection
      sections.push({
        key: ownSection,
        label: attr(el, 'data-pf-label') ?? humanize(ownSection),
        optional: attr(el, 'data-pf-optional') !== null,
      })
    }
    const listKey = attr(el, SLOT_ATTRS.list)
    if (listKey) {
      const items = elementsOf(el).map(readItem)
      slots.push({
        key: listKey,
        type: 'list',
        label: attr(el, 'data-pf-label') ?? labelFor(listKey, section),
        section,
        required: true,
        minItems: toNumber(attr(el, 'data-pf-min')) ?? 1,
        maxItems: toNumber(attr(el, 'data-pf-max-items')) ?? 12,
        fields: items[0]?.fields ?? [],
      })
      sample.slots[listKey] = items.map((item) => item.value)
      return
    }
    for (const { def, sample: value } of scalarSlots(el, section)) {
      if (!slots.some((s) => s.key === def.key)) {
        slots.push(def)
        sample.slots[def.key] = value
      }
    }
    for (const child of elementsOf(el)) visit(child, section)
  }
  for (const el of elementsOf(doc)) visit(el, null)
  return { manifest: { sections, slots, variables }, sample }
}

const lineOf = (el: Element) => el.sourceCodeLocation?.startLine
const isExternal = (url: string) => /^(https?:)?\/\//i.test(url.trim())

/** Import checks. Errors block a version; warnings don't. */
export function validateTemplate(files: TemplateFiles): TemplateIssue[] {
  const issues: TemplateIssue[] = []
  const add = (severity: TemplateIssue['severity'], file: TemplateFileName, message: string, line?: number) =>
    issues.push({ severity, file, message, ...(line ? { line } : {}) })
  const html = files['index.html']
  if (!html.trim()) {
    add('error', 'index.html', 'The HTML file is empty.')
    return issues
  }
  const doc = parseDocument(html)
  const seen = new Map<string, string>()
  let slotCount = 0

  const check = (el: Element, insideList: boolean) => {
    const line = lineOf(el)
    for (const { name, value } of el.attrs) {
      if (name.startsWith('data-pf-') && !KNOWN_ATTRS.has(name)) add('error', 'index.html', `Unknown marker ${name}.`, line)
      if (/^on[a-z]+$/.test(name)) add('error', 'index.html', `Move the inline ${name} handler to script.js.`, line)
      if ((name === 'src' || name === 'srcset' || name === 'poster') && isExternal(value))
        add('error', 'index.html', `External file “${value}”. Templates must be self-contained.`, line)
    }
    if (el.tagName === 'link') {
      const href = attr(el, 'href') ?? ''
      if (isExternal(href)) add('error', 'index.html', `External file “${href}”. Templates must be self-contained.`, line)
      else if (attr(el, 'rel') === 'stylesheet' && href !== 'styles.css')
        add('error', 'index.html', `Stylesheet “${href}” doesn’t exist. Use styles.css.`, line)
    }
    if (el.tagName === 'script') {
      const src = attr(el, 'src')
      if (src && !isExternal(src) && src !== 'script.js')
        add('error', 'index.html', `Script “${src}” doesn’t exist. Use script.js.`, line)
    }
    if (el.tagName === 'iframe' || el.tagName === 'object' || el.tagName === 'embed')
      add('error', 'index.html', `<${el.tagName}> isn’t allowed.`, line)
    if (el.tagName === 'img' && attr(el, 'alt') === null) add('warning', 'index.html', 'Image without alt text.', line)
    if (attr(el, SLOT_ATTRS.image) !== null && el.tagName !== 'img')
      add('error', 'index.html', 'data-pf-image only works on <img>.', line)
    if (attr(el, SLOT_ATTRS.link) !== null && el.tagName !== 'a')
      add('error', 'index.html', 'data-pf-link only works on <a>.', line)

    if (insideList) return
    for (const { def } of scalarSlots(el, null)) {
      slotCount++
      const previous = seen.get(def.key)
      if (previous && previous !== def.type)
        add('error', 'index.html', `“${def.key}” is used as both ${previous} and ${def.type}.`, line)
      seen.set(def.key, def.type)
    }
    if (attr(el, SLOT_ATTRS.text) !== null && elementsOf(el).length > 0)
      add('error', 'index.html', `“${attr(el, SLOT_ATTRS.text)}” marks an element that contains other elements. Use data-pf-rich or move the marker.`, line)
  }
  const visit = (el: Element, insideList: boolean): void => {
    check(el, insideList)
    const list = attr(el, SLOT_ATTRS.list)
    if (list !== null) {
      slotCount++
      if (insideList) add('error', 'index.html', 'Lists can’t contain other lists.', lineOf(el))
      if (elementsOf(el).length === 0) add('error', 'index.html', `List “${list}” needs at least one sample item.`, lineOf(el))
    }
    for (const child of elementsOf(el)) visit(child, insideList || list !== null)
  }
  for (const el of elementsOf(doc)) visit(el, false)

  const title = find(doc, 'title')
  if (!title || attr(title, SLOT_ATTRS.text) === null)
    add('warning', 'index.html', 'The page title isn’t editable. Add data-pf-text="meta.title" to <title>.', title ? lineOf(title) : undefined)
  if (slotCount === 0) add('error', 'index.html', 'No editable places found. Mark at least one with data-pf-text.')

  files['styles.css'].split('\n').forEach((text, i) => {
    if (/@import/i.test(text)) add('error', 'styles.css', '@import isn’t allowed.', i + 1)
    else if (/url\(\s*['"]?(https?:)?\/\//i.test(text)) add('error', 'styles.css', 'External file in url(). Templates must be self-contained.', i + 1)
  })
  files['script.js'].split('\n').forEach((text, i) => {
    if (/\b(fetch|XMLHttpRequest|WebSocket|importScripts)\b|\bimport\s*\(/.test(text))
      add('error', 'script.js', 'Templates can’t make network requests.', i + 1)
  })
  return issues
}

/**
 * The locked part of a page: all slot values removed and lists reduced to one
 * item. Two pages conform to the same template when their skeletons match.
 */
export function skeletonOf(html: string, hiddenSections: string[] = []): string {
  const doc = parseDocument(html)
  const blank = (el: Element) => {
    if (attr(el, SLOT_ATTRS.text) !== null || attr(el, SLOT_ATTRS.rich) !== null) el.childNodes = []
    const varies = (name: string) =>
      (name === 'content' && (attr(el, SLOT_ATTRS.content) !== null || attr(el, 'data-pf-var') !== null)) ||
      ((name === 'src' || name === 'alt') && attr(el, SLOT_ATTRS.image) !== null) ||
      (name === 'href' && attr(el, SLOT_ATTRS.link) !== null)
    el.attrs = el.attrs.filter((a) => !varies(a.name))
  }
  walk(doc, (el) => {
    const section = attr(el, 'data-pf-section')
    if (section && hiddenSections.includes(section) && el.parentNode) {
      setChildren(el.parentNode, el.parentNode.childNodes.filter((c) => c !== el))
      return false
    }
    blank(el)
    if (attr(el, SLOT_ATTRS.list) !== null) {
      const first = elementsOf(el)[0]
      setChildren(el, first ? [first] : [])
    }
    return true
  })
  return toHtml(doc).replace(/>\s+</g, '><')
}

export const isBlankHtml = (html: string) => cleanText(textOf(toFragment(html))) === ''
