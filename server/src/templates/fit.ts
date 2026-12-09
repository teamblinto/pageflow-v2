import {
  adaptContent,
  ApiError,
  conformsToTemplate,
  emptyLists,
  fillTemplate,
  isImage,
  isList,
  readTemplate,
  skeletonOf,
  validateContent,
  validateTemplate,
  type ContentIssue,
  type ImageValue,
  type PageContent,
  type TemplateFiles,
  type TemplateIssue,
  type TemplateVersion,
} from '@pageflow/shared'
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

/** Parsing is recursive, so thousands of nested tags overflow the stack. That is bad input, not a fault of ours. */
function nested<T>(fn: () => T, tooDeep: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof RangeError) return tooDeep()
    throw e
  }
}

export const skeletonHash = (html: string): string => sha256(skeletonOf(html))

const conforms = (files: TemplateFiles, content: PageContent) => conformsToTemplate(fillTemplate(files, content), files, content)

/**
 * Slots whose value is allowed but breaks the HTML around it, for example a link inside text that is
 * already a link. Found by trying them one at a time, so only for pages that don't conform.
 */
const misfits = ({ manifest, sample, files }: TemplateVersion, content: PageContent) =>
  manifest.slots.filter(({ key }) => {
    const value = content.slots[key]
    return value !== undefined && !conforms(files, { ...sample, slots: { ...sample.slots, [key]: value } })
  })

const refuse = (issues: ContentIssue[]) =>
  new ApiError('invalid', issues[0]?.message ?? 'The page no longer matches its template.', Object.fromEntries(issues.map((i) => [i.path, i.message])))

/** Throws unless the content follows every rule and the rendered page differs from the template only in slot values. */
export const assertFits = (media: Media, version: TemplateVersion, hash: string, content: PageContent): void =>
  nested(
    () => checkFit(media, version, hash, content),
    () => {
      throw new ApiError('invalid', 'The text on this page has too many tags inside each other.')
    },
  )
function checkFit(media: Media, version: TemplateVersion, hash: string, content: PageContent): void {
  const issues = contentIssues(media, version, content)
  if (issues.length > 0) throw refuse(issues)
  const html = fillTemplate(version.files, content)
  // The stored hash also notices a template that isn't what was published.
  if (conformsToTemplate(html, version.files, content) && (content.hiddenSections.length > 0 || emptyLists(content).length > 0 || skeletonHash(html) === hash)) return
  throw refuse(misfits(version, content).map(({ key, label }) => ({ path: key, message: `${label} doesn’t fit in its place on the page. Use simpler text without links.` })))
}

/** Moves content to another version. What doesn't fit becomes the new version's sample, which the page checks then report. */
export function adaptTo(media: Media, version: TemplateVersion, previous: PageContent): PageContent {
  const { manifest, sample, files } = version
  const content = structuredClone(adaptContent(manifest, sample, previous))
  // Another template's sample picture passes the general rules, but belongs to that template.
  for (const place of imagesIn(content)) {
    const own = samplesFor(sample, place)[0]
    if (own && !isKnownImage(media, sample, place)) place.replace({ ...own })
  }
  if (!conforms(files, content)) for (const { key } of misfits(version, content)) content.slots[key] = structuredClone(sample.slots[key] ?? '')
  return content
}

/** The shared checks, and that the template's own sample content can be saved. Otherwise no page could start from it. */
export const templateIssues = (media: Media, files: TemplateFiles): TemplateIssue[] => nested(() => findIssues(media, files), () => [error('This HTML has too many tags inside each other.')])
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
