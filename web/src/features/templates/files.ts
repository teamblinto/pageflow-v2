import { readTemplate, renderPage, type TemplateFileName, type TemplateFiles } from '@pageflow/shared'

export const FILE_NAMES: TemplateFileName[] = ['index.html', 'styles.css', 'script.js']
export const FILE_LABELS: Record<TemplateFileName, string> = { 'index.html': 'HTML', 'styles.css': 'CSS', 'script.js': 'JS' }

export const sameFiles = (a: TemplateFiles, b: TemplateFiles) => FILE_NAMES.every((name) => a[name] === b[name])

/** The template filled with its own sample copy. */
export const renderSample = (files: TemplateFiles) => renderPage(files, readTemplate(files['index.html']).sample)
