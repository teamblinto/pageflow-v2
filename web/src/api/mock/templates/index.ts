import type { TemplateFiles } from '@pageflow/shared'
import html from '@pageflow/shared/templates/leadgen/index.html?raw'
import js from '@pageflow/shared/templates/leadgen/script.js?raw'
import css from '@pageflow/shared/templates/leadgen/styles.css?raw'
import samples from '@pageflow/shared/templates/samples.json'

const files: Record<string, TemplateFiles> = {
  leadgen: { 'index.html': html, 'styles.css': css, 'script.js': js },
}

/** The templates every new workspace starts with. */
export const sampleTemplates = samples.map((sample) => ({ ...sample, files: files[sample.slug]! }))
