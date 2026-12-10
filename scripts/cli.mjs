/** `npm run cli -- <command>`: the command line for the data of `npm run dev`. */
import process from 'node:process'
import { checkInstalled, checkNode, cliArgs, loadEnv, run } from './lib.mjs'

checkNode()
checkInstalled()
loadEnv()
process.exitCode = await run(process.execPath, cliArgs(process.argv.slice(2)))
