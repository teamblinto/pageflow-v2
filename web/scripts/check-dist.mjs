/* global console, process, URL */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Fails when a normal build contains code or data that is only for tests or for the server. */
const web = fileURLToPath(new URL('..', import.meta.url))
const read = (dir) =>
  readdirSync(join(web, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => ({ name: e.name, text: readFileSync(join(e.parentPath, e.name), 'utf8') }))

const problems = []
const dist = read('dist')
if (!dist.some((f) => f.name === 'index.html')) problems.push('there is no index.html')

const mock = read('src/api/mock')
for (const mark of ['pageflow-mock', 'pf-mock-session', 'fieldnote.example', 'Brightwell Solar', 'owner-setup']) {
  // Otherwise a renamed string would make this check pass forever.
  if (!mock.some((f) => f.text.includes(mark))) problems.push(`“${mark}” isn’t in the mock any more: choose another string here`)
  for (const f of dist) if (f.text.includes(mark)) problems.push(`${f.name} contains “${mark}” from the mock`)
}
for (const f of dist) if (f.text.includes('ZodError')) problems.push(`${f.name} contains zod: import only types from @pageflow/shared/rpc`)
// The app's Content Security Policy blocks them.
for (const f of dist) if (f.name.endsWith('.html') && /<script(?![^>]*\ssrc=)/i.test(f.text)) problems.push(`${f.name} has an inline script`)

if (problems.length > 0) {
  console.error(`dist isn’t right:\n${problems.map((p) => `- ${p}`).join('\n')}`)
  process.exit(1)
}
console.log('dist contains no test code')
