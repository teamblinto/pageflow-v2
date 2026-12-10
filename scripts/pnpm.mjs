/** `node scripts/pnpm.mjs …` is `pnpm …`, also on a computer without pnpm. */
import process from 'node:process'
import { checkNode, pnpm } from './lib.mjs'

checkNode()
process.exitCode = await pnpm(process.argv.slice(2))
