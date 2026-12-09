import type { TemplateFileName, TemplateFiles } from '@pageflow/shared'

export const FILE_NAMES: TemplateFileName[] = ['index.html', 'styles.css', 'script.js']
export const FILE_LABELS: Record<TemplateFileName, string> = { 'index.html': 'HTML', 'styles.css': 'CSS', 'script.js': 'JS' }

export const sameFiles = (a: TemplateFiles, b: TemplateFiles) => FILE_NAMES.every((name) => a[name] === b[name])
