import { EgressError } from './policy'
import { guardedFetch, type FetchOptions } from './fetch'

export interface FetchedPage {
  /** After redirects. */
  url: string
  status: number
  title: string
  text: string
  /** The page had more text than this. */
  cut: boolean
}

const MAX_CHARS = 40_000
const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', shy: '', zwj: '', zwnj: '',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•', middot: '·',
  copy: '©', reg: '®', trade: '™', deg: '°', euro: '€', pound: '£', yen: '¥', cent: '¢', times: '×', divide: '÷', minus: '−', plusmn: '±',
  frac12: '½', frac14: '¼', frac34: '¾', sect: '§', para: '¶', prime: '′', larr: '←', rarr: '→', uarr: '↑', darr: '↓',
  eacute: 'é', egrave: 'è', ecirc: 'ê', aacute: 'á', agrave: 'à', acirc: 'â', iacute: 'í', oacute: 'ó', ocirc: 'ô', uacute: 'ú', ntilde: 'ñ', ccedil: 'ç',
  uuml: 'ü', ouml: 'ö', auml: 'ä', Uuml: 'Ü', Ouml: 'Ö', Auml: 'Ä', szlig: 'ß', aring: 'å', aelig: 'æ', oslash: 'ø',
}
const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,30});?/gi, (all, body: string) => {
    if (!body.startsWith('#')) return ENTITIES[body] ?? ENTITIES[body.toLowerCase()] ?? all
    const code = /^#x/i.test(body) ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1))
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ''
  })

/*
 * Pages are hostile input and this runs on the server's only thread, so every step takes
 * linear time. `<!--.*?-->` would search to the end of the page again for each unclosed
 * `<!--`, and a tree builder walks up the whole tree for each nested tag. Ported from bitz.
 */

/** Only ASCII, so positions stay the same. */
const lowerCase = (s: string) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase())

/** Where `</tag>` ends, at or after `from`. */
function closeAfter(lower: string, tag: string, from: number): number {
  const needle = `</${tag}`
  for (let i = lower.indexOf(needle, from); i >= 0; i = lower.indexOf(needle, i + needle.length)) {
    let j = i + needle.length
    while (/\s/.test(lower[j] ?? '')) j++
    if (lower[j] === '>') return j + 1
  }
  return -1
}
/** Removes elements with everything in them. One that is never closed stays. */
function withoutElements(html: string, tags: string): string {
  const open = new RegExp(`<(${tags})[\\s>]`, 'gi')
  const lower = lowerCase(html)
  const unclosed = new Set<string>()
  let out = ''
  let last = 0
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const tag = (m[1] ?? '').toLowerCase()
    if (unclosed.has(tag)) continue
    const end = closeAfter(lower, tag, open.lastIndex)
    // Not closed from here means not closed later either, so never look again.
    if (end < 0) unclosed.add(tag)
    else {
      out += `${html.slice(last, m.index)} `
      last = open.lastIndex = end
    }
  }
  return out + html.slice(last)
}
function withoutComments(html: string): string {
  let out = ''
  let last = 0
  for (let i = html.indexOf('<!--'); i >= 0; i = html.indexOf('<!--', last)) {
    const end = html.indexOf('-->', i + 4)
    if (end < 0) break
    out += `${html.slice(last, i)} `
    last = end + 3
  }
  return out + html.slice(last)
}
/** For patterns that end in `>`. After the last `>` nothing can match, so nothing is tried there. */
function replaceTags(s: string, pattern: RegExp, by: string): string {
  const end = s.lastIndexOf('>') + 1
  return s.slice(0, end).replace(pattern, by) + s.slice(end)
}
function titleOf(html: string): string {
  const lower = lowerCase(html)
  const start = lower.indexOf('<title')
  const open = start < 0 ? -1 : html.indexOf('>', start)
  const close = open < 0 ? -1 : lower.indexOf('</title>', open + 1)
  return close < 0 ? '' : decodeEntities(replaceTags(html.slice(open + 1, close), /<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
}

const BLOCKS = 'address|article|aside|blockquote|br|dd|details|div|dl|dt|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|th|thead|tfoot|tr|ul'
const blockTags = new RegExp(`<\\/?(?:${BLOCKS})(?:\\s[^>]*)?\\/?>`, 'gi')

/** What a person would read on the page. */
export function htmlToText(html: string): { title: string; text: string } {
  let body = withoutElements(withoutElements(withoutComments(html), 'head'), 'script|style|noscript|template|svg|math|iframe|object|canvas|select|button')
  body = replaceTags(body, /<li(?:\s[^>]*)?>/gi, '\n• ')
  body = replaceTags(body, blockTags, '\n')
  body = replaceTags(body, /<[^>]*>/g, ' ')
  return { title: titleOf(html), text: tidy(decodeEntities(body)) }
}
const tidy = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

function decode(body: Buffer, contentType: string): string {
  const named = /charset\s*=\s*"?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]{1,200}charset\s*=\s*["']?([\w-]+)/i.exec(body.subarray(0, 2048).toString('latin1'))?.[1]
  try {
    return new TextDecoder(named ?? 'utf-8').decode(body)
  } catch {
    return new TextDecoder().decode(body)
  }
}

export async function fetchPage(url: string, o: Pick<FetchOptions, 'policy' | 'resolver' | 'signal'> & Partial<Pick<FetchOptions, 'maxBytes' | 'timeoutMs'>> & { maxChars?: number }): Promise<FetchedPage> {
  const { maxChars = MAX_CHARS, ...options } = o
  const res = await guardedFetch(url, { maxBytes: 3 * 1024 * 1024, timeoutMs: 15_000, accept: 'text/html,application/xhtml+xml,text/plain;q=0.9', ...options })
  const type = res.contentType.split(';', 1)[0]?.trim().toLowerCase()
  const html = type === 'text/html' || type === 'application/xhtml+xml'
  if (!html && type !== 'text/plain') throw new EgressError('not_a_page', 'This address isn’t a web page with text.')
  const raw = decode(res.body, res.contentType)
  const { title, text } = html ? htmlToText(raw) : { title: '', text: raw.trim() }
  return { url: res.url, status: res.status, title, text: text.slice(0, maxChars), cut: text.length > maxChars }
}
