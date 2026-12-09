import type { TemplateFiles } from '@pageflow/shared'
import clinicHtml from './clinic/index.html?raw'
import clinicCss from './clinic/styles.css?raw'
import clinicJs from './clinic/script.js?raw'
import launchHtml from './launch/index.html?raw'
import launchCss from './launch/styles.css?raw'
import launchJs from './launch/script.js?raw'
import studioHtml from './studio/index.html?raw'
import studioCss from './studio/styles.css?raw'
import studioJs from './studio/script.js?raw'

/**
 * Sample templates. Each one is self-contained HTML, CSS and JS that follows the
 * marker contract in ARCHITECTURE.md section 4.
 */
export interface SampleTemplate {
  slug: string
  name: string
  description: string
  category: string
  files: TemplateFiles
}

export const sampleTemplates: SampleTemplate[] = [
  {
    slug: 'clinic',
    name: 'Practice',
    description: 'A calm page for clinics, therapists and other appointment-led services.',
    category: 'Services',
    files: { 'index.html': clinicHtml, 'styles.css': clinicCss, 'script.js': clinicJs },
  },
  {
    slug: 'studio',
    name: 'Workshop',
    description: 'Large pictures and quiet type for makers, interiors, restaurants and independent studios.',
    category: 'Studios',
    files: { 'index.html': studioHtml, 'styles.css': studioCss, 'script.js': studioJs },
  },
  {
    slug: 'launch',
    name: 'Launch',
    description: 'A direct page for software and new products, with features, steps and questions.',
    category: 'Products',
    files: { 'index.html': launchHtml, 'styles.css': launchCss, 'script.js': launchJs },
  },
]
