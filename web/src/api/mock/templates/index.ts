import type { TemplateFiles } from '@pageflow/shared'
import clinicHtml from '@pageflow/shared/templates/clinic/index.html?raw'
import clinicJs from '@pageflow/shared/templates/clinic/script.js?raw'
import clinicCss from '@pageflow/shared/templates/clinic/styles.css?raw'
import launchHtml from '@pageflow/shared/templates/launch/index.html?raw'
import launchJs from '@pageflow/shared/templates/launch/script.js?raw'
import launchCss from '@pageflow/shared/templates/launch/styles.css?raw'
import samples from '@pageflow/shared/templates/samples.json'
import studioHtml from '@pageflow/shared/templates/studio/index.html?raw'
import studioJs from '@pageflow/shared/templates/studio/script.js?raw'
import studioCss from '@pageflow/shared/templates/studio/styles.css?raw'

const files: Record<string, TemplateFiles> = {
  clinic: { 'index.html': clinicHtml, 'styles.css': clinicCss, 'script.js': clinicJs },
  studio: { 'index.html': studioHtml, 'styles.css': studioCss, 'script.js': studioJs },
  launch: { 'index.html': launchHtml, 'styles.css': launchCss, 'script.js': launchJs },
}

/** The templates every new workspace starts with. */
export const sampleTemplates = samples.map((sample) => ({ ...sample, files: files[sample.slug]! }))
