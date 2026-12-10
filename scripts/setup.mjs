/** `npm run setup`: from a fresh checkout to something that starts. Safe to run again. */
import process from 'node:process'
import { checkInstalled, checkNode, cliArgs, loadEnv, pnpm, run, say } from './lib.mjs'

checkNode()
say('Installing what Pageflow needs …')
if ((await pnpm(['install', '--frozen-lockfile'])) !== 0) process.exit(1)
checkInstalled()
loadEnv()
say('\nPreparing the workspace …')
// Creates the folders and the database on its way.
if ((await run(process.execPath, cliArgs(['setup']))) !== 0) process.exit(1)
say(`
Next: \`npm run dev\`. The link above opens once Pageflow is running.
As long as there is no owner, \`npm run dev\` prints a new link, which replaces this one.`)
