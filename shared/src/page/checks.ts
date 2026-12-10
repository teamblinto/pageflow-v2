import type { Answers, BriefAnswer, FormSchema, PageCheck, PageContent, SlotDef, SlotManifest, SlotValue } from '../types'
import { isHiddenSlot, isImage, isLink, isList, validateContent } from './content'

const same = (a: SlotValue | undefined, b: SlotValue | undefined) => JSON.stringify(a) === JSON.stringify(b)
/**
 * Buttons and headings such as "How it works" may legitimately equal the sample. The page's
 * own title and its main headline can't: they say what this one page is about. That headline
 * is in the first section that is always there, which an announcement bar above it isn't.
 */
const mayMatchSample = (manifest: SlotManifest, def: SlotDef) =>
  def.type === 'image' || /\.label$/.test(def.key) || (/\.title$/.test(def.key) && def.section !== null && def.section !== (manifest.sections.find((s) => !s.optional) ?? manifest.sections[0])?.key)

/** Everything about a page that can be checked without a browser. */
export function checkPage(manifest: SlotManifest, sample: PageContent, content: PageContent): PageCheck[] {
  const checks: PageCheck[] = validateContent(manifest, content).map((issue) => ({
    id: `rule:${issue.path}`,
    severity: 'error',
    message: issue.message,
    slot: issue.path.replace(/\[.*$/, ''),
  }))
  for (const def of manifest.slots) {
    if (isHiddenSlot(def, content)) continue
    const value = content.slots[def.key]
    const section = manifest.sections.find((s) => s.key === def.section)?.label
    const where = section ? `${section}: ${def.label.toLowerCase()}` : def.label
    if (def.type === 'link') {
      if (isLink(value) && value.href === '#') checks.push({ id: `link:${def.key}`, severity: 'warning', message: `${where} doesn’t go anywhere yet.`, slot: def.key })
    } else if (!mayMatchSample(manifest, def) && same(value, sample.slots[def.key])) {
      checks.push({ id: `sample:${def.key}`, severity: 'error', message: `Replace the sample content in ${where}.`, slot: def.key })
    }
    if (isImage(value) && !value.alt.trim()) checks.push({ id: `alt:${def.key}`, severity: 'warning', message: `${where} has no alt text.`, slot: def.key })
    if (isList(value) && value.length === 0 && def.minItems !== 0) checks.push({ id: `empty:${def.key}`, severity: 'error', message: `${where} is empty.`, slot: def.key })
  }
  return checks
}

/** A client's answers as the plain, editable text a brief starts from. */
export const answersToBrief = (schema: FormSchema, answers: Answers): BriefAnswer[] =>
  schema.fields
    .filter((f) => f.type !== 'section')
    .map((f) => {
      const value = answers[f.id]
      const text = Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v : v.name)).join(', ') : (value ?? '')
      return { id: f.id, label: f.label, value: text }
    })
    .filter((a) => a.value !== '')
