import { ApiError, MAX, type TemplateFileName, type TemplateFiles } from '@pageflow/shared'
import { z } from 'zod'
import { ToolError } from '../../contract'
import { changedLines, type Detail } from '../details'
import { PART } from '../text'

/** Reading and changing parts of template files, which can be far larger than what a model can take. */

export const FILE_NAMES = ['index.html', 'styles.css', 'script.js'] as const satisfies TemplateFileName[]
export const file = z.enum(FILE_NAMES)

const LINES = 500
/** Pictures as data and minified code make lines of any length. */
const LONG_LINE = 2000

export const linesOf = (text: string) => text.split(/\r?\n/)
export const sizes = (files: TemplateFiles) => FILE_NAMES.map((name) => `${name}: ${linesOf(files[name]).length} lines, ${files[name].length} characters`).join('\n')

/** Lines with their numbers, and how to go on. `column` reads on within one long line. */
export function readLines(text: string, o: { from?: number | undefined; lines?: number | undefined; column?: number | undefined }): { text: string; note: string } {
  const all = linesOf(text)
  const from = o.from ?? 1
  const first = all[from - 1]
  if (first === undefined) throw new ToolError(`This file has ${all.length} lines.`)
  if (o.column !== undefined) {
    const start = o.column - 1
    if (start >= first.length) throw new ToolError(`Line ${from} has ${first.length} characters.`)
    const end = Math.min(first.length, start + PART)
    return { text: first.slice(start, end), note: `Line ${from}, characters ${o.column} to ${end} of ${first.length}.${end < first.length ? ` Go on with from ${from}, column ${end + 1}.` : ''}` }
  }
  const shown: string[] = []
  let size = 0
  for (const line of all.slice(from - 1, from - 1 + (o.lines ?? LINES))) {
    const n = from + shown.length
    const row = `${n}\t${line.length > LONG_LINE ? `${line.slice(0, LONG_LINE)} [${line.length - LONG_LINE} more characters. Read them with from ${n}, column ${LONG_LINE + 1}]` : line}`
    if (size + row.length > PART) break
    shown.push(row)
    size += row.length + 1
  }
  const to = from + shown.length - 1
  return { text: shown.join('\n'), note: `Lines ${from} to ${to} of ${all.length}.${to < all.length ? ` Go on with from ${to + 1}.` : ''}` }
}

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
const MAX_MATCHES = 40
const AROUND = 100
/** Where a text is, ignoring case. */
export function findText(files: TemplateFiles, names: readonly TemplateFileName[], text: string): { rows: string[]; total: number } {
  const rows: string[] = []
  let total = 0
  for (const name of names)
    for (const [i, line] of linesOf(files[name]).entries())
      for (const { index } of line.matchAll(new RegExp(escaped(text), 'giu'))) {
        total++
        if (rows.length >= MAX_MATCHES) continue
        const [start, end] = [Math.max(0, index - AROUND), index + text.length + AROUND]
        rows.push(`${name} line ${i + 1}, column ${index + 1}: ${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`)
      }
  return { rows, total }
}

export const edits = z
  .array(z.strictObject({ file, find: z.string().min(1).max(100_000).describe('Exact text that occurs once in the file'), replace: z.string().max(200_000) }))
  .min(1)
  .max(30)
export type Edit = z.infer<typeof edits>[number]

function count(text: string, find: string): number {
  const at = text.indexOf(find)
  // Overlapping ones are two places as well.
  return at < 0 ? 0 : text.lastIndexOf(find) === at ? 1 : Math.max(2, text.split(find).length - 1)
}
/** One after another, and all or nothing. Every text must be there exactly once, so an edit can't land in the wrong place. `details` is for the question before it. */
function edit(files: TemplateFiles, list: Edit[]): { files: TemplateFiles; details: Detail[] } {
  const next = { ...files }
  const details: Detail[] = []
  const problems: Record<string, string> = {}
  for (const [i, edit] of list.entries()) {
    const text = next[edit.file]
    // Files saved on Windows end their lines differently from what a model writes.
    const windows = count(text, edit.find) === 0 && text.includes('\r\n')
    const [find, replace] = [edit.find, edit.replace].map((t) => (windows ? t.replace(/\r?\n/g, '\r\n') : t)) as [string, string]
    const found = count(text, find)
    const at = text.indexOf(find)
    if (found === 1) {
      next[edit.file] = text.slice(0, at) + replace + text.slice(at + find.length)
      details.push(changedLines(list.length > 1 ? `Change ${i + 1}, ${edit.file}` : edit.file, find, replace, linesOf(text.slice(0, at)).length) ?? { label: `Change ${i + 1}, ${edit.file}`, value: 'No difference' })
    } else problems[`edit ${i + 1}`] = found === 0 ? `This text isn’t in ${edit.file}. It has to match exactly, with every space.` : `This text is in ${edit.file} ${found} times. Include more of what is around it.`
  }
  if (Object.keys(problems).length) throw new ApiError('invalid', 'Nothing was changed, because not every text was found exactly once.', problems)
  const large = FILE_NAMES.find((name) => next[name].length > MAX.templateFile)
  if (large) throw new ToolError(`${large} can have up to ${MAX.templateFile} characters.`)
  return { files: next, details }
}
export const applyEdits = (files: TemplateFiles, list: Edit[]) => edit(files, list).files
export const editDetails = (files: TemplateFiles, list: Edit[]) => edit(files, list).details
/** What differs between two versions of a template. */
export const fileDetails = (before: TemplateFiles, after: TemplateFiles) => FILE_NAMES.flatMap((name) => changedLines(name, before[name], after[name]) ?? [])
