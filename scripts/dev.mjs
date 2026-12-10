/** `npm run dev`: the server, which restarts when its code changes, and Vite for the web app. Ctrl+C stops both. */
import { spawn, spawnSync } from 'node:child_process'
import { watch } from 'node:fs'
import { createRequire } from 'node:module'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { clearTimeout, setTimeout } from 'node:timers'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL, URL } from 'node:url'
import { checkInstalled, checkNode, cliArgs, fail, loadEnv, root, say, tsx, windows } from './lib.mjs'

checkNode()
checkInstalled()
loadEnv()

const env = (name, fallback) => process.env[name]?.trim() || fallback
const port = Number(env('PAGEFLOW_PORT', '4310'))
const appUrl = env('PAGEFLOW_APP_URL', 'http://pageflow.localhost:4300')
const webPort = Number(new URL(appUrl).port || 4300)
const inboxPort = env('PAGEFLOW_SMTP_HOST') ? null : Number(env('PAGEFLOW_INBOX_PORT', '4325'))

/** Tries both, because on Windows two programs can listen on the same port. */
async function isBusy(number) {
  const answers = await new Promise((done) => {
    const socket = connect({ port: number, host: '127.0.0.1' })
    socket.once('connect', () => done(true)).once('error', () => done(false))
    socket.once('connect', () => socket.destroy())
  })
  if (answers) return true
  return new Promise((done) => {
    const probe = createServer()
    probe.once('error', () => done(true))
    probe.listen(number, '127.0.0.1', () => probe.close(() => done(false)))
  })
}
for (const [name, number, setting] of [['the web app', webPort, 'PAGEFLOW_APP_URL'], ['the server', port, 'PAGEFLOW_PORT'], ['the inbox', inboxPort, 'PAGEFLOW_INBOX_PORT']]) {
  if (number && (await isBusy(number))) fail(`Port ${number}, for ${name}, is in use. Is Pageflow already running? Stop that program, or set ${setting} in .env to another port.`)
}

const prefixed = (name) => (text) => {
  for (const line of String(text).split(/\r?\n/)) if (line.trim()) process.stdout.write(`${name} │ ${line}\n`)
}

const serverArgs = ['--disable-warning=ExperimentalWarning', '--import', pathToFileURL(join(root, 'scripts/dev-child.mjs')).href, '--import', tsx(), 'src/main.ts']
let server = null
function startServer() {
  const child = spawn(process.execPath, serverArgs, { cwd: join(root, 'server'), stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  for (const output of [child.stdout, child.stderr]) createInterface({ input: output }).on('line', prefixed('server'))
  child.ended = new Promise((done) => child.once('exit', done))
  void child.ended.then(() => {
    if (server === child && !stopping) say('The server stopped. It starts again when its code changes.')
  })
  server = child
}
async function stopServer() {
  const child = server
  server = null
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  if (child.connected) child.send('stop', () => undefined)
  const late = setTimeout(() => {
    if (windows) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    else child.kill('SIGKILL')
  }, 27_000)
  await child.ended
  clearTimeout(late)
}

let vite = null
let stopping = false
async function stop(code) {
  if (stopping) return
  stopping = true
  if (code === 0) say('\nStopping …')
  await Promise.all([restarting, vite?.close().catch(() => undefined)])
  await stopServer()
  process.exit(code)
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => void stop(0))

/** Settles when no restart is under way. */
let restarting = Promise.resolve()
let soon
/** Waits a moment, because editors and git write several files at once. */
function restartSoon() {
  clearTimeout(soon)
  soon = setTimeout(() => {
    restarting = restarting.then(async () => {
      if (stopping) return
      say('The code changed. Restarting the server …')
      await stopServer()
      if (!stopping) startServer()
    })
  }, 200)
}
startServer()
for (const dir of ['server/src', 'shared/src', 'shared/templates']) {
  watch(join(root, dir), { recursive: true }, (_, name) => {
    if (name && /\.(ts|json|html|css|js)$/.test(name) && !/\.test\.ts$/.test(name)) restartSoon()
  })
}

const { createServer: createVite, createLogger } = await import(pathToFileURL(createRequire(join(root, 'web/package.json')).resolve('vite')).href)
const toServer = { target: `http://127.0.0.1:${port}`, changeOrigin: false }
const write = prefixed('web   ')
const logger = createLogger('info', { console: { log: write, warn: write, error: write } })
try {
  vite = await createVite({
    root: join(root, 'web'),
    configFile: join(root, 'web/vite.config.ts'),
    customLogger: logger,
    clearScreen: false,
    server: { port: webPort, proxy: { '/api': { ...toServer, ws: true }, '/media': toServer, '/open': toServer } },
  })
  await vite.listen()
} catch (e) {
  say(`The web app couldn’t start: ${e instanceof Error ? e.message : e}`)
  await stop(1)
}

const healthy = () => globalThis.fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.ok, () => false)
for (let n = 1; !stopping && !(await healthy()); n++) {
  if (n === 60) say('The server isn’t up yet. Its messages are above. It tries again when a file changes.')
  await sleep(500)
}

if (!stopping) {
  // Prints nothing to stdout when there is an owner.
  const link = await new Promise((done) => {
    const child = spawn(process.execPath, cliArgs(['setup']), { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.once('close', () => done(out.trim()))
  })
  say(`
  Pageflow       ${appUrl}
  Public pages   ${env('PAGEFLOW_PUBLIC_URL', `http://preview.localhost:${port}`)}
  Private pages  ${env('PAGEFLOW_PRIVATE_URL', `http://pf.localhost:${port}`)}
  Emails         ${inboxPort ? `http://localhost:${inboxPort}` : `sent through ${env('PAGEFLOW_SMTP_HOST')}`}
${link ? `\n  There is no owner yet. This link creates one. It works once, within 24 hours:\n  ${link}\n` : ''}
  Ctrl+C stops everything.
`)
}
