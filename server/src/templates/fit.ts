import {
  adaptContent,
  ApiError,
  conformsToTemplate,
  emptyLists,
  fillTemplate,
  isImage,
  isList,
  readTemplate,
  SLOT_ATTRS,
  skeletonOf,
  validateContent,
  validateTemplate,
  type ContentIssue,
  type ImageValue,
  type PageContent,
  type SlotValue,
  type TemplateFiles,
  type TemplateIssue,
  type TemplateVersion,
} from '@pageflow/shared'
import { attr, elementsOf, isElement, parseDocument, sanitizeInline, setChildren, toFragment, toHtml, walk, type Element, type ParentNode } from '@pageflow/shared/dom'
import type { Media } from '../services'
import { sha256 } from '../util'

/** Whether content fits a template. The rules are in `shared`; this adds what only the server knows: which images exist. */

type Rules = Pick<TemplateVersion, 'manifest' | 'sample'>

interface PlacedImage {
  slot: string
  field: string | null
  path: string
  image: ImageValue
  replace: (image: ImageValue) => void
}
function imagesIn(content: PageContent): PlacedImage[] {
  return Object.entries(content.slots).flatMap(([slot, value]): PlacedImage[] => {
    if (isImage(value)) return [{ slot, field: null, path: slot, image: value, replace: (image) => void (content.slots[slot] = image) }]
    if (!isList(value)) return []
    return value.flatMap((item, i) =>
      Object.entries(item).flatMap(([field, v]) => (isImage(v) ? [{ slot, field, path: `${slot}[${i}].${field}`, image: v, replace: (image: ImageValue) => void (item[field] = image) }] : [])),
    )
  })
}

const samplesFor = (sample: PageContent, place: PlacedImage) =>
  imagesIn(sample).filter((s) => s.slot === place.slot && s.field === place.field).map((s) => s.image)

const UPLOAD = /^\/media\/([\w.-]+)$/
/** An uploaded image, or the template's own picture for this place. Never a PDF, and never other data. */
function isKnownImage(media: Media, sample: PageContent, place: PlacedImage): boolean {
  const { src } = place.image
  if (!src.startsWith('/media/')) return samplesFor(sample, place).some((s) => s.src === src)
  const name = UPLOAD.exec(src)?.[1]
  return name !== undefined && media.find(name)?.mime.startsWith('image/') === true
}

export function contentIssues(media: Media, { manifest, sample }: Rules, content: PageContent): ContentIssue[] {
  const issues = validateContent(manifest, content)
  if (issues.length > 0) return issues
  // Hidden sections count too, because they can be shown again.
  return imagesIn(content)
    .filter((place) => !isKnownImage(media, sample, place))
    .map(({ slot, field, path }) => {
      const def = manifest.slots.find((d) => d.key === slot)
      const label = (field === null ? def : def?.fields?.find((f) => f.key === field))?.label ?? path
      return { path, message: `${label} needs an uploaded image.` }
    })
}

/**
 * Runs whatever reads HTML from members. Both the parser's limit on elements and nesting that
 * overflows the stack end in a RangeError. That is bad input, not a fault of ours.
 */
export function nestingChecked<T>(read: () => T): T {
  try {
    return read()
  } catch (e) {
    if (e instanceof RangeError) throw new ApiError('invalid', 'The HTML has too many elements, or too many inside each other.')
    throw e
  }
}

export const skeletonHash = (html: string, page = false): string => sha256(skeletonOf(html, { page }))

const conforms = (files: TemplateFiles, content: PageContent) => conformsToTemplate(fillTemplate(files, content), files, content)

/**
 * Whether rich text leaves the HTML around it alone. A browser decides that from the elements a
 * text is in, so only those are written and read again, and the size of the page doesn't matter.
 */
function fitsIn(place: Element, html: string): boolean {
  // Attributes don't count, except this one: it says whether MathML may contain HTML.
  const shell = (el: Element): Element => ({ ...el, attrs: el.attrs.filter((a) => a.name === 'encoding'), childNodes: [] })
  const inner = shell(place)
  inner.attrs.push({ name: SLOT_ATTRS.rich, value: '' })
  let page: ParentNode = inner
  for (let parent = place.parentNode; parent; parent = isElement(parent) ? parent.parentNode : null) {
    const doctype = parent.childNodes.filter((c) => c.nodeName === '#documentType')
    const outer: ParentNode = isElement(parent) ? shell(parent) : { ...parent, childNodes: [] }
    setChildren(outer, [...doctype, page as Element])
    page = outer
  }
  const around = () => skeletonOf(toHtml(page), { page: true })
  const before = around()
  setChildren(inner, toFragment(html).childNodes)
  return around() === before
}

/**
 * Slots whose value is allowed but breaks the HTML around it, for example a link inside text that
 * is already a link. Only rich text can do that: other values are escaped or go into attributes.
 */
function misfits(files: TemplateFiles, { slots }: PageContent): Set<string> {
  const found = new Set<string>()
  /** Many slots have the same tags inside the same elements, and so the same answer. Of the text, only whether there is any counts. */
  const known = new Map<string, boolean>()
  const fits = (place: Element, html: string) => {
    let key = html.replace(/<(\/?\w+)(?:"[^"]*"|[^">])*>|[^<]+/g, (text, tag?: string) => (tag ? `<${tag}` : /[^ \t\n\f\r]/.test(text) ? '.' : '_'))
    for (let el: ParentNode | null = place; el && isElement(el); el = el.parentNode) key += ` ${el.tagName} ${attr(el, 'encoding') ?? ''}`
    const answer = known.get(key) ?? fitsIn(place, html)
    known.set(key, answer)
    return answer
  }
  const check = (place: Element, slot: string, value: SlotValue | undefined) => {
    if (typeof value !== 'string' || found.has(slot)) return
    const html = sanitizeInline(value)
    if (html.includes('<') && !fits(place, html)) found.add(slot)
  }
  const visit = (el: Element, list: string | null) => {
    const key = attr(el, SLOT_ATTRS.rich)
    const items = list === null ? null : slots[list]
    if (key === null) return
    if (list === null) check(el, key, slots[key])
    else if (isList(items)) for (const item of items) check(el, list, item[key])
  }
  walk(parseDocument(files['index.html']), (el) => {
    const list = attr(el, SLOT_ATTRS.list)
    if (list === null) return visit(el, null)
    // Every item is a copy of the first one.
    const [item] = elementsOf(el)
    if (item) {
      visit(item, list)
      walk(item, (child) => visit(child, list))
    }
    return false
  })
  return found
}

const refuse = (issues: ContentIssue[]) =>
  new ApiError('invalid', issues[0]?.message ?? 'The page no longer matches its template.', Object.fromEntries(issues.map((i) => [i.path, i.message])))

/** Throws unless the content follows every rule and the rendered page differs from the template only in slot values. */
export const assertFits = (media: Media, version: TemplateVersion, hash: string, content: PageContent): void => nestingChecked(() => checkFit(media, version, hash, content))
function checkFit(media: Media, version: TemplateVersion, hash: string, content: PageContent): void {
  const issues = contentIssues(media, version, content)
  if (issues.length > 0) throw refuse(issues)
  const html = fillTemplate(version.files, content)
  // The stored hash also notices a template that isn't what was published.
  if (conformsToTemplate(html, version.files, content) && (content.hiddenSections.length > 0 || emptyLists(content).length > 0 || skeletonHash(html, true) === hash)) return
  const wrong = misfits(version.files, content)
  throw refuse(version.manifest.slots.filter(({ key }) => wrong.has(key)).map(({ key, label }) => ({ path: key, message: `${label} doesn’t fit in its place on the page. Use simpler text without links.` })))
}

/** Moves content to another version. What doesn't fit becomes the new version's sample, which the page checks then report. */
export const adaptTo = (media: Media, version: TemplateVersion, previous: PageContent): PageContent => nestingChecked(() => adapt(media, version, previous))
function adapt(media: Media, { manifest, sample, files }: TemplateVersion, previous: PageContent): PageContent {
  const content = structuredClone(adaptContent(manifest, sample, previous))
  // Another template's sample picture passes the general rules, but belongs to that template.
  for (const place of imagesIn(content)) {
    const own = samplesFor(sample, place)[0]
    if (own && !isKnownImage(media, sample, place)) place.replace({ ...own })
  }
  for (const key of misfits(files, content)) content.slots[key] = structuredClone(sample.slots[key] ?? '')
  return content
}

/** The shared checks, and that the template's own sample content can be saved. Otherwise no page could start from it. */
export function templateIssues(media: Media, files: TemplateFiles): TemplateIssue[] {
  try {
    return nestingChecked(() => findIssues(media, files))
  } catch (e) {
    if (e instanceof ApiError) return [error(e.message)]
    throw e
  }
}
const error = (message: string): TemplateIssue => ({ severity: 'error', file: 'index.html', message })
function findIssues(media: Media, files: TemplateFiles): TemplateIssue[] {
  const issues = validateTemplate(files)
  if (issues.some((i) => i.severity === 'error')) return issues
  const rules = readTemplate(files['index.html'])
  const broken = contentIssues(media, rules, rules.sample).map((i) => error(`The sample content breaks a rule. ${i.message}`))
  if (broken.length > 0) return [...issues, ...broken]
  return conforms(files, rules.sample) ? issues : [...issues, error('This HTML changes when a browser reads it. Check for tags that aren’t closed or nested correctly.')]
}
export function assertValidTemplate(media: Media, files: TemplateFiles): void {
  const error = templateIssues(media, files).find((i) => i.severity === 'error')
  if (error) throw new ApiError('invalid', error.message)
}
