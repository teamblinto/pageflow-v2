import type { ConfirmationPart } from '@pageflow/shared'
import { ToolError } from '../contract'

/*
 * What a question shows. An approval covers everything the call does, so nothing is shortened or
 * left out here: what doesn't fit on a card can't be approved in chat.
 */

export type Detail = ConfirmationPart['details'][number]

/** More than anyone would check. */
const MAX_CARD = 200_000

/**
 * Characters that show nothing or turn the direction of a text, so that it reads as something
 * else. Emoji are made with some of them, and only known ones count as emoji. The pattern is a
 * string because TypeScript's target doesn't know the `v` flag yet.
 */
const HIDDEN = new RegExp(String.raw`\p{RGI_Emoji}|[[\p{Cc}--[\n\t]]\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}⠀]`, 'gv')
const SHOWN = new RegExp(String.raw`^\p{RGI_Emoji}$`, 'v')
const code = (char: string) => `⟨U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}⟩`
/** The text as it is, with its line breaks and a code for each character that can't be seen. */
export const visible = (text: string) => text.replace(/\r\n/g, '\n').replace(HIDDEN, (found) => (SHOWN.test(found) ? found : code(found)))
export const visibleLine = (text: string) => visible(text).replace(/\s+/g, ' ').trim()

/** The details of a question, in full. The page needs every label to be different. */
export function rows(details: Detail[]): Detail[] {
  const used = new Set<string>()
  const unique = (label: string) => {
    let name = label
    for (let n = 2; used.has(name); n++) name = `${label} (${n})`
    used.add(name)
    return name
  }
  const shown = details.map(({ label, value, before }): Detail => ({ label: unique(visibleLine(label)), value: visible(value) || '(empty)', ...(before && before !== value ? { before: visible(before) } : {}) }))
  const size = shown.reduce((sum, d) => sum + d.label.length + d.value.length + (d.before?.length ?? 0), 0)
  if (size > MAX_CARD) throw new ToolError(`This is too much for a member to check in one question: ${size} characters, and ${MAX_CARD} fit. Nothing was done. Make the change in smaller steps, or ask the member to do it in the editor.`)
  return shown
}

const linesOf = (text: string) => (text === '' ? [] : text.split(/\r?\n/))
const shownLines = (lines: string[]) => (lines.length ? lines.join('\n') || '(empty line)' : '(nothing)')
/**
 * What differs between two versions of a text, without the lines they begin and end with in
 * common. Null when they are the same. `first` is the number of the first line, for a piece of a file.
 */
export function changedLines(name: string, before: string, after: string, first = 1): Detail | null {
  if (before === after) return null
  const [old, next] = [linesOf(before), linesOf(after)]
  const shorter = Math.min(old.length, next.length)
  let start = 0
  while (start < shorter && old[start] === next[start]) start++
  let end = 0
  while (end < shorter - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++
  const [gone, added] = [old.slice(start, old.length - end), next.slice(start, next.length - end)]
  if (gone.length + added.length === 0) return { label: name, value: 'Only how lines end in the file, which can’t be seen' }
  const from = first + start
  const place = old.length === 0 && first === 1 ? 'new' : gone.length === 0 ? (from === 1 ? 'before line 1' : `after line ${from - 1}`) : gone.length === 1 ? `line ${from}` : `lines ${from} to ${from + gone.length - 1}`
  return { label: `${name}, ${place}`, value: shownLines(added), ...(gone.length ? { before: shownLines(gone) } : {}) }
}
