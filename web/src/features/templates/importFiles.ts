import type { TemplateFileName, TemplateFiles } from '@pageflow/shared'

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
  return { 'index.html': await read('index.html'), 'styles.css': await read('styles.css'), 'script.js': await read('script.js') }
}
