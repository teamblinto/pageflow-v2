import { ApiError, isImage, isList, renderPage, type PageCheck, type PageContent, type SlotManifest, type SlotValue, type TemplateFiles } from '@pageflow/shared'
import { MAX_RENDER_MEDIA, RENDER_MEDIA } from '../renderer'
import type { RenderInput, RenderResult, Services } from '../services'
import { nestingChecked } from '../templates/fit'
import { errorText } from '../util'
import { mediaIn } from './pages'

/** The page with every file it may load, ready for the renderer. Missing files stay out, and show up as broken images. */
export async function renderInput(s: Services, files: TemplateFiles, content: PageContent): Promise<Pick<RenderInput, 'html' | 'media'>> {
  const { html, names } = nestingChecked(() => {
    const html = renderPage(files, content, RENDER_MEDIA)
    return { html, names: mediaIn(html, RENDER_MEDIA) }
  })
  const media: RenderInput['media'] = []
  let bytes = 0
  for (const name of names) {
    const file = s.media.find(name)
    if (!file?.mime.startsWith('image/')) continue
    bytes += file.bytes
    if (bytes > MAX_RENDER_MEDIA) throw new ApiError('invalid', 'The images on this page are too large together.')
    try {
      media.push({ name, mime: file.mime, data: await s.media.read(name) })
    } catch (e) {
      s.log.error('an image can’t be read', { name, reason: errorText(e) })
    }
  }
  return { html, media }
}

const WIDTHS = [
  { width: 390, where: 'on phones' },
  { width: 1280, where: 'on computers' },
]

const shows = (value: SlotValue | undefined, src: string): boolean =>
  isImage(value) ? value.src.startsWith(src) : isList(value) && value.some((item) => Object.values(item).some((field) => shows(field, src)))

function imageCheck(manifest: SlotManifest, content: PageContent, image: RenderResult['brokenImages'][number]): PageCheck {
  const src = image.src.startsWith(RENDER_MEDIA) ? `/media/${image.src.slice(RENDER_MEDIA.length)}` : image.src
  const using = manifest.slots.filter((slot) => src && shows(content.slots[slot.key], src))
  const slot = using.find((candidate) => candidate.section === image.section) ?? using[0]
  const section = manifest.sections.find((candidate) => candidate.key === image.section)?.label
  const label = slot ? (section ? `${section}: ${slot.label.toLowerCase()}` : slot.label) : section ? `${section}: a picture` : 'A picture'
  return { id: `browser:image:${slot?.key ?? image.section ?? 'page'}`, severity: 'error', message: `${label}${slot?.type === 'list' ? ' has a picture that' : ''} doesn’t load.`, slot: slot?.key ?? null }
}

function checksFrom(manifest: SlotManifest, content: PageContent, result: RenderResult, { width, where }: (typeof WIDTHS)[number]): PageCheck[] {
  const checks = result.brokenImages.map((image) => imageCheck(manifest, content, image))
  // One pixel is rounding.
  if (result.overflow > 1) {
    const section = manifest.sections.find((candidate) => candidate.key === result.overflowSection)?.label
    checks.unshift({ id: `browser:overflow:${width}`, severity: 'error', message: `${section ? `${section} is` : 'The page is'} wider than the screen ${where}.`, slot: null })
  }
  const [error] = result.scriptErrors
  if (error) checks.push({ id: 'browser:script', severity: 'warning', message: `The template’s script has an error: ${error}`, slot: null })
  return checks
}

/** Looks at a page at both widths. Throws only when the renderer can't be reached; a page that can't be shown is a finding. */
export async function checkInBrowser(s: Services, page: { files: TemplateFiles; manifest: SlotManifest; content: PageContent }): Promise<PageCheck[]> {
  const found = new Map<string, PageCheck>()
  try {
    const input = await renderInput(s, page.files, page.content)
    for (const size of WIDTHS) {
      const result = await s.renderer.render({ ...input, width: size.width, screenshot: false })
      // The same picture is usually broken at both widths. Say it once.
      for (const check of checksFrom(page.manifest, page.content, result, size)) if (!found.has(check.id)) found.set(check.id, check)
    }
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== 'invalid') throw e
    found.set('browser:page', { id: 'browser:page', severity: 'error', message: e.message, slot: null })
  }
  return [...found.values()]
}
