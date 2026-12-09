import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TemplateFiles } from '@pageflow/shared'
import { z } from 'zod'

const list = z.array(z.strictObject({ slug: z.string().regex(/^[a-z0-9-]+$/), name: z.string().min(1), description: z.string(), category: z.string().min(1) }))

export interface SampleTemplate extends z.infer<typeof list.element> {
  files: () => TemplateFiles
}
/** The templates that ship with the app: `samples.json` and a folder for each one. */
export function readSamples(dir: string): SampleTemplate[] {
  const read = (...path: string[]) => readFileSync(join(dir, ...path), 'utf8')
  return list.parse(JSON.parse(read('samples.json'))).map((sample) => ({
    ...sample,
    files: () => ({ 'index.html': read(sample.slug, 'index.html'), 'styles.css': read(sample.slug, 'styles.css'), 'script.js': read(sample.slug, 'script.js') }),
  }))
}
