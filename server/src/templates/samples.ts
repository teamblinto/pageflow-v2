import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TemplateFiles } from '@pageflow/shared'
import { z } from 'zod'
import { sha256 } from '../util'

const list = z.array(z.strictObject({ slug: z.string().regex(/^[a-z0-9-]+$/), name: z.string().min(1), description: z.string(), category: z.string().min(1) }))

export interface SampleTemplate extends z.infer<typeof list.element> {
  files: () => TemplateFiles
}
/** Equal for two templates with the same details and files. */
export const sampleHash = (t: { name: string; description: string; category: string; files: TemplateFiles }): string =>
  sha256(JSON.stringify([t.name, t.description, t.category, t.files['index.html'], t.files['styles.css'], t.files['script.js']]))

/** Samples that shipped before and don't any more, with their `sampleHash`. */
export const readRetired = (dir: string): Map<string, string> =>
  new Map(Object.entries(z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(join(dir, 'retired.json'), 'utf8')))))

/** The templates that ship with the app: `samples.json` and a folder for each one. */
export function readSamples(dir: string): SampleTemplate[] {
  const read = (...path: string[]) => readFileSync(join(dir, ...path), 'utf8')
  return list.parse(JSON.parse(read('samples.json'))).map((sample) => ({
    ...sample,
    files: () => ({ 'index.html': read(sample.slug, 'index.html'), 'styles.css': read(sample.slug, 'styles.css'), 'script.js': read(sample.slug, 'script.js') }),
  }))
}
