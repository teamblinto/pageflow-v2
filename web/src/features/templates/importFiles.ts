import type { TemplateFileName, TemplateFiles } from '@pageflow/shared'
import { parseDocument, walk } from '@pageflow/shared/dom'

const MAX_BYTES = 1024 * 1024
const KINDS: { file: TemplateFileName; label: string; pattern: RegExp }[] = [
  { file: 'index.html', label: 'HTML', pattern: /\.html?$/i },
  { file: 'styles.css', label: 'CSS', pattern: /\.css$/i },
  { file: 'script.js', label: 'JavaScript', pattern: /\.m?js$/i },
]

type Picked<T> = Partial<Record<TemplateFileName, T>>
export type PickResult<T> = { ok: true; files: Picked<T> } | { ok: false; message: string }

/** Sorts chosen files into the three parts of a template by their extension. */
export function pickFiles<T extends { name: string; size: number }>(chosen: T[]): PickResult<T> {
  const files: Picked<T> = {}
  for (const item of chosen) {
    const kind = KINDS.find((k) => k.pattern.test(item.name))
    if (!kind) return { ok: false, message: `“${item.name}” isn’t an HTML, CSS or JavaScript file.` }
    if (files[kind.file]) return { ok: false, message: `Choose only one ${kind.label} file. If you have more, combine them first.` }
    if (item.size > MAX_BYTES) return { ok: false, message: `“${item.name}” is larger than 1 MB.` }
    files[kind.file] = item
  }
  return files['index.html'] ? { ok: true, files } : { ok: false, message: 'Include an HTML file.' }
}

export async function readFiles(files: Picked<File>): Promise<TemplateFiles> {
  const read = async (name: TemplateFileName) => (await files[name]?.text()) ?? ''
  return {
    'index.html': relink(await read('index.html'), { link: files['styles.css']?.name, script: files['script.js']?.name }),
    'styles.css': await read('styles.css'),
    'script.js': await read('script.js'),
  }
}

/** The path in a link to a file of one's own, such as `css/style.css`. Null for other sites and `data:`. */
function localPath(url: string): string | null {
  if (/^\s*([a-z][a-z\d+.-]*:|[\\/]{2})/i.test(url)) return null
  const path = url.trim().replace(/[?#].*$/s, '').replace(/^(\.?\/)+/, '')
  try {
    return decodeURIComponent(path).toLowerCase()
  } catch {
    return path.toLowerCase()
  }
}

/** Files get new names, so links to them have to change too. The rest of the HTML stays as it was written. */
export function relink(html: string, names: { link: string | undefined; script: string | undefined }): string {
  const found = { link: [] as Link[], script: [] as Link[] }
  walk(parseDocument(html), ({ tagName, attrs, sourceCodeLocation }) => {
    if (tagName !== 'link' && tagName !== 'script') return
    const name = tagName === 'link' ? 'href' : 'src'
    const path = localPath(attrs.find((a) => a.name === name)?.value ?? '')
    const at = sourceCodeLocation?.attrs?.[name]
    if (at && path && path.split('/').at(-1) === names[tagName]?.toLowerCase()) found[tagName].push({ path, start: at.startOffset, end: at.endOffset, text: tagName === 'link' ? 'href="styles.css"' : 'src="script.js"' })
  })
  // Two folders can have a file with this name. Only one was chosen, and nothing says which.
  const links = Object.values(found).flatMap((all) => (new Set(all.map((l) => l.path)).size === 1 ? all : []))
  return links.sort((a, b) => b.start - a.start).reduce((text, l) => text.slice(0, l.start) + l.text + text.slice(l.end), html)
}
interface Link {
  path: string
  start: number
  end: number
  text: string
}
