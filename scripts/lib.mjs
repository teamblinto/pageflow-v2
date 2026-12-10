/** What the commands in the root package.json share. Only Node, so they run before anything is installed. */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

export const root = resolve(import.meta.dirname, '..')
export const windows = process.platform === 'win32'
/** Where the person typed the command. npm itself moves to the root. */
export const cwd = process.env.INIT_CWD ?? process.cwd()

/** Text for people goes to stderr, so that stdout carries only results. */
export const say = (line = '') => void process.stderr.write(`${line}\n`)
export function fail(message) {
  say(message)
  process.exit(1)
}

export function checkNode() {
  if (Number(process.versions.node.split('.')[0]) < 24) fail(`Pageflow needs Node 24 or newer. This is ${process.version}. Get it from https://nodejs.org.`)
}
export function checkInstalled() {
  if (!['server/node_modules/tsx', 'web/node_modules/vite'].every((path) => existsSync(join(root, path)))) fail('Run `npm run setup` first. It installs what Pageflow needs.')
}
/** Settings for development. What is already in the environment wins. */
export function loadEnv() {
  const file = join(root, '.env')
  if (existsSync(file)) process.loadEnvFile(file)
}

/** Runs a program with this terminal and returns its exit code. */
export function run(command, args, options = {}) {
  return new Promise((done, broken) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', ...options })
    child.once('error', broken)
    child.once('close', (code) => done(code ?? 1))
  })
}

// Not `packageManager` in package.json: pnpm would then want itself in the lockfile. The same version is in deploy/Dockerfile.
const PNPM = 'pnpm@12.18.0'
/** pnpm as it is installed, or else the right version through npx, which comes with Node. */
export function pnpm(args) {
  const env = { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' }
  const installed = spawnSync('pnpm --version', { cwd: root, env, shell: true, stdio: 'ignore' }).status === 0
  const [command, ...all] = installed ? ['pnpm', ...args] : ['npx', '--yes', PNPM, ...args]
  if (!windows) return run(command, all, { env })
  // On Windows both are .cmd files, which only start through a shell.
  const quote = (arg) => (/^[\w@:./\\=-]+$/.test(arg) ? arg : `"${arg.replaceAll('"', '\\"')}"`)
  return run([command, ...all.map(quote)].join(' '), [], { env, shell: true })
}

/** What lets Node run TypeScript. Only after `checkInstalled`. */
export const tsx = () => pathToFileURL(createRequire(join(root, 'server/package.json')).resolve('tsx')).href
/** Arguments with which Node runs the command line from its source. */
export const cliArgs = (args) => ['--disable-warning=ExperimentalWarning', '--import', tsx(), join(root, 'server/src/cli.ts'), ...args]
