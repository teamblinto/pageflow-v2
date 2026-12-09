import { isExternal } from './dom'

/**
 * What a browser would load because of some CSS. Templates can be large and come from anyone,
 * so everything here reads the text once, and reads it the way a browser does: a comment
 * inside a string isn't a comment.
 */

/** An escape such as `@\69mport` means the same to a browser. */
const unescape = (css: string) =>
  css.replace(/\\(?:([0-9a-f]{1,6})\s?|([^\n]))/gi, (_all, hex: string | undefined, char: string | undefined) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : (char ?? '')))

const NAME_END = /(?:[\w-]|[^\p{ASCII}]|\\(?:[0-9a-f]{1,6}\s?|[^\n0-9a-f]))+$/iu
/** The longest way to write `url` with escapes, and a character more to see that the name is longer. */
const URL_NAME = 25
const QUOTE_NEXT = /\s*["']/y
/** Whether the bracket at `at` opens a `url(` without quotes, in which nothing has a special meaning. */
function opensUrl(css: string, at: number): boolean {
  const name = NAME_END.exec(css.slice(Math.max(0, at - URL_NAME), at))?.[0]
  if (name === undefined || unescape(name).toLowerCase() !== 'url') return false
  QUOTE_NEXT.lastIndex = at + 1
  return !QUOTE_NEXT.test(css)
}

/** Removes comments and keeps their line breaks, so a line in the result is the same line in the file. */
export function withoutComments(css: string): string {
  const kept: string[] = []
  let from = 0
  let i = 0
  const skipTo = (end: string, breaksAtLine: boolean) => {
    for (i++; i < css.length && css[i] !== end && !(breaksAtLine && css[i] === '\n'); i++) if (css[i] === '\\') i++
  }
  for (; i < css.length; i++) {
    const c = css[i]
    if (c === '\\') i++
    else if (c === '"' || c === "'") skipTo(c, true)
    else if (c === '(' && opensUrl(css, i)) skipTo(')', false)
    else if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      const stop = end < 0 ? css.length : end + 2
      kept.push(css.slice(from, i), css.slice(i, stop).replace(/[^\n]+/g, ' '))
      from = stop
      i = stop - 1
    }
  }
  kept.push(css.slice(from))
  return kept.join('')
}

const URLS = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*))\s*\)?/gi
const inside = (url: string) => /^(data:|#)/i.test(url)
/** A plain string in `image-set()` is an address too. */
function imageSetFile(css: string): string | undefined {
  for (const { index } of css.matchAll(/image-set\(/gi)) {
    let depth = 0
    for (let i = index + 9; i < css.length; i++) {
      const c = css[i]
      if (c === '(') depth++
      else if (c === ')' && --depth === 0) break
      else if (c === ';' && depth === 0) break
      else if (c === '"' || c === "'") {
        const end = css.indexOf(c, i + 1)
        const text = css.slice(i + 1, end < 0 ? undefined : end)
        if (!inside(text.trim()) && !/type\(\s*$/i.test(css.slice(Math.max(index, i - 20), i))) return text
        if (end < 0) break
        i = end
      }
    }
  }
  return undefined
}

/** What is wrong with CSS that has no comments. */
export function plainCssProblem(source: string): string | null {
  const css = unescape(source)
  if (/@import/i.test(css)) return '@import isn’t allowed.'
  const file = [...css.matchAll(URLS)].map((m) => (m[1] ?? m[2] ?? m[3] ?? '').trim()).find((url) => !inside(url)) ?? imageSetFile(css)
  if (file === undefined) return null
  return isExternal(file) ? 'External file in url(). Templates must be self-contained.' : `The file “${file.slice(0, 80)}” in url() isn’t part of the template. Include it as a data: address.`
}
/** What is wrong with the CSS of a file, a <style> or a style attribute. */
export const cssProblem = (css: string) => plainCssProblem(withoutComments(css))
