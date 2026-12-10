/* global console, process */
import { existsSync, rmSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { build } from 'esbuild'

/**
 * dist/main.js is the server, dist/cli.js the `pageflow` command and dist/renderer.js the
 * process that runs Chromium. The first two share code and need a few installed packages.
 * The renderer is one file that needs nothing, because its container has nothing else.
 */

/** Native code, or a package that starts a program it brings along. */
const INSTALLED = ['sharp', '@anthropic-ai/claude-agent-sdk']
process.chdir(import.meta.dirname)
rmSync('dist', { recursive: true, force: true })

const shared = {
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // `ws` uses these only when they are installed.
  external: ['bufferutil', 'utf-8-validate'],
  legalComments: 'eof',
  logLevel: 'warning',
  metafile: true,
  // CommonJS packages still call require() for Node's own modules.
  banner: { js: "import { createRequire as pageflowRequire } from 'node:module'; const require = pageflowRequire(import.meta.url);" },
}
const app = await build({
  ...shared,
  entryPoints: { main: 'src/main.ts', cli: 'src/cli.ts' },
  external: [...shared.external, ...INSTALLED],
  splitting: true,
  // Beside the entry points, not in a folder: the code finds its other files relative to itself.
  chunkNames: 'chunk-[hash]',
})
const renderer = await build({ ...shared, entryPoints: { renderer: 'src/renderer/main.ts' } })

/** Fails when the build contains something that is only for tests, or needs something that won't be there. */
const problems = []
const TEST_ONLY = /(^|\/)(test|fixtures)\/|\.test\.ts$|testkit|testPages|fakeProvider|vitest/
const inputs = (meta) => Object.values(meta.outputs).flatMap((o) => Object.keys(o.inputs))
for (const path of [...inputs(app.metafile), ...inputs(renderer.metafile)]) if (TEST_ONLY.test(path.replace(/^.*node_modules\//, 'package:'))) problems.push(`${path} is only for tests`)
// Otherwise moving it would make this check pass forever.
if (!existsSync('test/fakeProvider.ts')) problems.push('the fake AI isn’t in test/fakeProvider.ts any more: check TEST_ONLY')

const imports = (meta) => new Set(Object.values(meta.outputs).flatMap((o) => o.imports.filter((i) => i.external && !isBuiltin(i.path)).map((i) => i.path)))
// The last two are how Puppeteer downloads a browser. It loads them only then, and nobody asks it to.
const optional = new Set([...shared.external, 'proxy-agent', 'yauzl'])
for (const name of imports(app.metafile)) if (!INSTALLED.includes(name) && !optional.has(name)) problems.push(`the server needs ${name}, which isn’t installed in production`)
for (const name of imports(renderer.metafile)) if (!optional.has(name)) problems.push(`the renderer needs ${name}, but has to work alone`)
// It must never be able to read settings, data or logins.
for (const path of inputs(renderer.metafile)) if (/^src\/(?!renderer\/|log\.ts|util\.ts)/.test(path)) problems.push(`the renderer contains ${path}`)

if (problems.length > 0) {
  console.error(`dist isn’t right:\n${problems.map((p) => `- ${p}`).join('\n')}`)
  process.exit(1)
}
for (const [file, { bytes }] of [...Object.entries(app.metafile.outputs), ...Object.entries(renderer.metafile.outputs)]) console.log(`${file}  ${Math.ceil(bytes / 1024)} kB`)
console.log('dist contains no test code')
