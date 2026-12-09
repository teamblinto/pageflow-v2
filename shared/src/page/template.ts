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
import { cssProblem, plainCssProblem, withoutComments } from './css'
import { attr, cleanText, elementsOf, find, isElement, isExternal, isSafeImage, isSafeLink, parseDocument, setChildren, textOf, toFragment, toHtml, toOuterHtml, walk } from './dom'
import type { Element, ParentNode } from './dom'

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

/** Separated by `|` or a comma, except inside brackets: `rgb(0, 0, 0) | red`. */
export function splitOptions(value: string | null): string[] {
  const options = ['']
  let depth = 0
  for (const c of value ?? '') {
    if (c === '(') depth++
    else if (c === ')') depth = Math.max(0, depth - 1)
    if (depth === 0 && (c === '|' || c === ',')) options.push('')
    else options[options.length - 1] += c
  }
  return options.map((o) => o.trim()).filter(Boolean)
}

function labelFor(key: string, section: string | null): string {
  const short = section && key.startsWith(`${section}.`) ? key.slice(section.length + 1) : key
  return humanize(short)
}

/** A link slot on a form is where the form sends its answers. */
export const linkAttr = (el: Element) => (el.tagName === 'form' ? 'action' : 'href')

/** Scalar slots declared on one element, with the element's own sample value. */
export function scalarSlots(el: Element, section: string | null): { def: SlotDef; sample: ScalarSlotValue }[] {
  const found: { def: SlotDef; sample: ScalarSlotValue }[] = []
  const add = (key: string | null, type: SlotDef['type'], sample: () => ScalarSlotValue) => {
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
      sample: sample(),
    })
  }
  add(attr(el, SLOT_ATTRS.text), 'text', () => cleanText(textOf(el)))
  add(attr(el, SLOT_ATTRS.content), 'text', () => attr(el, 'content') ?? '')
  add(attr(el, SLOT_ATTRS.rich), 'rich', () => cleanText(toHtml(el)))
  add(attr(el, SLOT_ATTRS.image), 'image', () => ({ src: attr(el, 'src') ?? '', alt: attr(el, 'alt') ?? '' }))
  add(attr(el, SLOT_ATTRS.link), 'link', () => ({ href: attr(el, linkAttr(el)) ?? '#' }))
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
  const slots = new Map<string, SlotDef>()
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
      slots.set(listKey, {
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
      const first = slots.get(def.key)
      if (!first) {
        slots.set(def.key, def)
        sample.slots[def.key] = value
      } else if (section !== first.section && !first.alsoIn?.includes(section)) (first.alsoIn ??= []).push(section)
    }
    for (const child of elementsOf(el)) visit(child, section)
  }
  for (const el of elementsOf(doc)) visit(el, null)
  return { manifest: { sections, slots: [...slots.values()], variables }, sample }
}

const lineOf = (el: Element) => el.sourceCodeLocation?.startLine

/** Their text is code or isn't shown, so a slot there could change how the page works. */
const CODE_TAGS = new Set(['script', 'style', 'noscript', 'template', 'noembed', 'noframes', 'xmp', 'plaintext'])
const BANNED_TAGS = new Set(['iframe', 'object', 'embed', 'frame', 'frameset', 'applet', 'base', 'portal'])
/** Attributes that load a file. */
const FILE_ATTRS = new Set(['src', 'srcset', 'imagesrcset', 'poster', 'background', 'data', 'manifest', 'ping'])
const SVG_REFERENCES = new Set(['use', 'image', 'feimage', 'mpath', 'textpath', 'pattern', 'lineargradient', 'radialgradient', 'filter'])

function fileProblem(el: Element, name: string, value: string): string | null {
  const url = value.trim()
  if (name === 'src' && el.tagName === 'script') return isExternal(url) ? `External file “${url}”. Templates must be self-contained.` : url === 'script.js' ? null : `Script “${url}” doesn’t exist. Use script.js.`
  // Commas also occur inside data: addresses, so a set is allowed only when all of it is one.
  if (name === 'src' && el.tagName === 'img' ? isSafeImage(url) : /^data:/i.test(url) && !/\s(https?:)?\/\//i.test(url)) return null
  if (isExternal(url) || /(https?:)?\/\//i.test(url)) return `External file “${url.slice(0, 80)}”. Templates must be self-contained.`
  return `The file “${url.slice(0, 80)}” isn’t part of the template. Include it as a data: address.`
}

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
  const sections = new Set<string>()
  let slotCount = 0

  /** `keys` are the ones used so far, in the page or in one list item. */
  const check = (el: Element, keys: Map<string, string>, insideList: boolean) => {
    const line = lineOf(el)
    for (const { name, value } of el.attrs) {
      if (name.startsWith('data-pf-') && !KNOWN_ATTRS.has(name)) add('error', 'index.html', `Unknown marker ${name}.`, line)
      if (/^on[a-z]+$/.test(name)) add('error', 'index.html', `Move the inline ${name} handler to script.js.`, line)
      const problem = FILE_ATTRS.has(name) ? fileProblem(el, name, value) : name === 'style' ? cssProblem(value) : null
      if (problem) add('error', 'index.html', problem, line)
      if ((name === 'href' || name === 'xlink:href') && SVG_REFERENCES.has(el.tagName.toLowerCase()) && !/^\s*(#|data:image\/)/i.test(value))
        add('error', 'index.html', `The file “${value.slice(0, 80)}” isn’t part of the template.`, line)
    }
    if (el.tagName === 'link') {
      const href = attr(el, 'href') ?? ''
      if (isExternal(href)) add('error', 'index.html', `External file “${href}”. Templates must be self-contained.`, line)
      else if (attr(el, 'rel') === 'stylesheet' && href !== 'styles.css')
        add('error', 'index.html', `Stylesheet “${href}” doesn’t exist. Use styles.css.`, line)
    }
    if (el.tagName === 'style') {
      const problem = cssProblem(textOf(el))
      if (problem) add('error', 'index.html', problem, line)
    }
    if (el.tagName === 'a' || el.tagName === 'area') {
      const href = attr(el, 'href')
      if (href !== null && !isSafeLink(href)) add('error', 'index.html', `The link “${href.slice(0, 80)}” doesn’t work on a page of its own. Use https://, mailto:, tel: or #.`, line)
    }
    if (el.tagName === 'form') {
      const action = attr(el, 'action')
      if (!action || !/^(https:\/\/|#$)/i.test(action.trim())) add('error', 'index.html', 'A form needs an action that starts with https://, or # with data-pf-link so it can be filled in.', line)
    }
    if (el.attrs.some((a) => a.name === 'formaction')) add('error', 'index.html', 'formaction isn’t allowed. Set the action on the form.', line)
    if (el.tagName === 'meta') {
      const equiv = attr(el, 'http-equiv')
      if (equiv !== null && !/^(content-type|x-ua-compatible)$/i.test(equiv.trim())) add('error', 'index.html', `<meta http-equiv="${equiv}"> isn’t allowed.`, line)
    }
    if (BANNED_TAGS.has(el.tagName))
      add('error', 'index.html', `<${el.tagName}> isn’t allowed.`, line)
    if (el.tagName === 'img' && attr(el, 'alt') === null) add('warning', 'index.html', 'Image without alt text.', line)
    if (attr(el, SLOT_ATTRS.image) !== null && el.tagName !== 'img')
      add('error', 'index.html', 'data-pf-image only works on <img>.', line)
    if (attr(el, SLOT_ATTRS.link) !== null && el.tagName !== 'a' && el.tagName !== 'form')
      add('error', 'index.html', 'data-pf-link only works on <a> and <form>.', line)
    if (attr(el, SLOT_ATTRS.content) !== null && (el.tagName !== 'meta' || attr(el, 'http-equiv') !== null))
      add('error', 'index.html', 'data-pf-content only works on <meta name="…">.', line)
    if ((attr(el, SLOT_ATTRS.text) !== null || attr(el, SLOT_ATTRS.rich) !== null) && CODE_TAGS.has(el.tagName))
      add('error', 'index.html', `Text in <${el.tagName}> can’t be editable.`, line)
    if (attr(el, SLOT_ATTRS.rich) !== null && (el.tagName === 'title' || el.tagName === 'textarea'))
      add('error', 'index.html', `<${el.tagName}> can only hold plain text. Use data-pf-text.`, line)

    const section = attr(el, 'data-pf-section')
    if (section !== null && insideList) add('error', 'index.html', 'A list item can’t contain a section.', line)
    if (section && sections.has(section)) add('error', 'index.html', `Two sections are called “${section}”. Give each its own name.`, line)
    if (section) sections.add(section)
    for (const { def } of scalarSlots(el, null)) {
      slotCount++
      const previous = keys.get(def.key)
      if (previous && previous !== def.type)
        add('error', 'index.html', `“${def.key}” is used as both ${previous} and ${def.type}.`, line)
      keys.set(def.key, def.type)
    }
    if (attr(el, SLOT_ATTRS.text) !== null && elementsOf(el).length > 0)
      add('error', 'index.html', `“${attr(el, SLOT_ATTRS.text)}” marks an element that contains other elements. Use data-pf-rich or move the marker.`, line)
  }
  const visit = (el: Element, keys: Map<string, string>, insideList: boolean): void => {
    check(el, keys, insideList)
    // A browser can be told to show this as part of the page.
    if ('content' in el) for (const child of elementsOf(el.content as ParentNode)) visitHidden(child)
    const list = attr(el, SLOT_ATTRS.list)
    if (list !== null) {
      slotCount++
      if (insideList) add('error', 'index.html', 'Lists can’t contain other lists.', lineOf(el))
      else if (keys.has(list)) add('error', 'index.html', `“${list}” is used more than once. A list needs a name of its own.`, lineOf(el))
      keys.set(list, 'list')
      if (elementsOf(el).length === 0) add('error', 'index.html', `List “${list}” needs at least one sample item.`, lineOf(el))
    }
    for (const child of elementsOf(el)) visit(child, list === null ? keys : new Map<string, string>(), insideList || list !== null)
  }
  const visitHidden = (el: Element): void => {
    const marker = el.attrs.find((a) => a.name.startsWith('data-pf-'))
    if (marker) add('error', 'index.html', `${marker.name} doesn’t work inside <template>.`, lineOf(el))
    visit(el, new Map(), false)
  }
  const keys = new Map<string, string>()
  for (const el of elementsOf(doc)) visit(el, keys, false)

  const title = find(doc, 'title')
  if (!title || attr(title, SLOT_ATTRS.text) === null)
    add('warning', 'index.html', 'The page title isn’t editable. Add data-pf-text="meta.title" to <title>.', title ? lineOf(title) : undefined)
  if (slotCount === 0) add('error', 'index.html', 'No editable places found. Mark at least one with data-pf-text.')

  const styles = withoutComments(files['styles.css'])
  const cssIssues = styles.split('\n').flatMap((text, i) => {
    const message = plainCssProblem(text)
    return message ? [{ message, line: i + 1 }] : []
  })
  for (const { message, line } of cssIssues) add('error', 'styles.css', message, line)
  // What is spread over several lines only shows in the whole file.
  const whole = cssIssues.length === 0 ? plainCssProblem(styles) : null
  if (whole) add('error', 'styles.css', whole)
  files['script.js'].split('\n').forEach((text, i) => {
    if (/\b(fetch|XMLHttpRequest|WebSocket|importScripts)\b|\bimport\s*\(/.test(text))
      add('error', 'script.js', 'Templates can’t make network requests.', i + 1)
  })
  return issues
}

/**
 * The locked part of a page: all slot values removed and lists reduced to one item. Two pages
 * conform to the same template when their skeletons match. A template's sample items may
 * differ, because only the first is used. On a `page` every item has to be a copy of it, so
 * one that isn't stays in the skeleton.
 */
export function skeletonOf(html: string, o: { hiddenSections?: string[]; emptyLists?: string[]; page?: boolean } = {}): string {
  const doc = parseDocument(html)
  const blank = (el: Element) => {
    const varies = (name: string) =>
      (name === 'content' && (attr(el, SLOT_ATTRS.content) !== null || attr(el, 'data-pf-var') !== null)) ||
      ((name === 'src' || name === 'alt') && attr(el, SLOT_ATTRS.image) !== null) ||
      (name === linkAttr(el) && attr(el, SLOT_ATTRS.link) !== null)
    el.attrs = el.attrs.filter((a) => !varies(a.name))
    if (attr(el, SLOT_ATTRS.text) !== null || attr(el, SLOT_ATTRS.rich) !== null) el.childNodes = []
    else strip(el)
    const list = attr(el, SLOT_ATTRS.list)
    if (list !== null) {
      const first = elementsOf(el)[0]
      const locked = first && lockedHtml(first)
      const strange = o.page ? el.childNodes.filter((c) => (isElement(c) ? lockedHtml(c) !== locked : textOf(c).trim() !== '')) : []
      setChildren(el, first && !o.emptyLists?.includes(list) ? [first, ...strange] : strange)
    }
  }
  const strip = (parent: ParentNode) => {
    const hidden = (el: Element) => o.hiddenSections?.includes(attr(el, 'data-pf-section') ?? '') === true
    setChildren(parent, parent.childNodes.filter((c) => !(isElement(c) && hidden(c))))
    elementsOf(parent).forEach(blank)
  }
  strip(doc)
  return tidy(toHtml(doc))
}
const tidy = (html: string) => html.replace(/>\s+</g, '><')
const lockedHtml = (el: Element) => tidy(toOuterHtml(el))

export const isBlankHtml = (html: string) => cleanText(textOf(toFragment(html))) === ''
