/** `npm run stack`, `stack:stop`, `stack:logs` and `stack:cli`: Pageflow in Docker, as in production. See deploy/compose.yaml. */
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { pipeline } from 'node:stream/promises'
import { URL } from 'node:url'
import { checkNode, cwd, fail, root, run, say } from './lib.mjs'

const compose = (...args) => ['compose', '-f', join(root, 'deploy/compose.yaml'), ...args]
const docker = (...args) => run('docker', compose(...args))
function read(...args) {
  const { status, stdout, stderr } = spawnSync('docker', compose(...args), { cwd: root, encoding: 'utf8' })
  if (status !== 0) fail(stderr.trim())
  return stdout.trim()
}

function checkDocker() {
  const { status, stdout } = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' })
  if (status !== 0) fail('Docker isn’t running. Start Docker Desktop, or install it from https://docs.docker.com/get-docker/.')
  // The renderer's network, which not even the host is in, came with 28.
  if (Number.parseInt(stdout) < 28) fail(`Pageflow needs Docker 28 or newer. This is ${stdout.trim()}.`)
  if (spawnSync('docker', ['compose', 'version'], { stdio: 'ignore' }).status !== 0) fail('Docker Compose is missing. See https://docs.docker.com/compose/install/.')
}

/** Files that the containers get. Only the token has to exist. The others stay empty until someone needs them. */
function createSecrets() {
  const dir = join(root, 'deploy/secrets')
  mkdirSync(dir, { recursive: true })
  // The folder keeps other people out. The files are readable because the containers have users of their own.
  chmodSync(dir, 0o700)
  for (const [name, make] of [['renderer-token', () => randomBytes(32).toString('hex')], ['smtp-password', () => ''], ['google-client-secret', () => ''], ['figma-client-secret', () => '']]) {
    const path = join(dir, name)
    if (!existsSync(path) || (name === 'renderer-token' && !readFileSync(path, 'utf8').trim())) writeFileSync(path, make())
    chmodSync(path, 0o644)
  }
}

const isRunning = () => read('ps', '--status', 'running', '--quiet', 'app') !== ''

/** Asks through Caddy. Node can't look up .localhost names everywhere, so it goes to the port directly. */
const answers = (url, port) =>
  new Promise((done) => {
    const req = request({ host: '127.0.0.1', port, path: '/healthz', headers: { host: new URL(url).host }, timeout: 10_000 }, (res) => {
      res.resume()
      done(res.statusCode === 200)
    })
    req.once('timeout', () => req.destroy()).once('error', () => done(false))
    req.end()
  })

async function start() {
  const git = spawnSync('git', ['describe', '--always', '--dirty'], { cwd: root, encoding: 'utf8' })
  process.env.PAGEFLOW_VERSION ||= (git.status === 0 && git.stdout.trim()) || 'dev'
  say('Building and starting Pageflow. The first time takes several minutes …')
  if ((await docker('up', '--detach', '--build', '--wait', '--wait-timeout', '180')) !== 0) {
    say()
    await docker('logs', '--tail', '30')
    fail('\nPageflow didn’t start. The reason is above. `npm run stack:stop` cleans up, and your data stays.')
  }
  const { services } = JSON.parse(read('config', '--format', 'json'))
  const settings = services.app.environment
  const [app, pub, priv] = [settings.PAGEFLOW_APP_URL, settings.PAGEFLOW_PUBLIC_URL, settings.PAGEFLOW_PRIVATE_URL]
  if (app.startsWith('http:') && !(await answers(app, services.caddy.environment.PAGEFLOW_HTTP_PORT))) fail(`The containers are healthy, but ${app} doesn’t answer. See \`npm run stack:logs\`.`)
  const inbox = services.app.ports.find((p) => p.target === 4325)
  say(`
  Pageflow       ${app}
  Public pages   ${pub}
  Private pages  ${priv}
  Emails         ${settings.PAGEFLOW_SMTP_HOST ? `sent through ${settings.PAGEFLOW_SMTP_HOST}` : `http://localhost:${inbox.published}`}
`)
  const code = await docker('exec', '-T', 'app', 'pageflow', 'setup')
  say('\nIt keeps running in the background. `npm run stack:stop` stops it and keeps the data.')
  return code
}

/** The archive comes through stdout, so the container needs no folder of this computer. */
async function backup([input, ...more]) {
  if (more.length > 0) fail('Use: npm run stack:cli -- backup [path]')
  // Works with the stack stopped too.
  const command = isRunning() ? ['exec', '-T', 'app'] : ['run', '--rm', '-T', '--no-deps', 'app']
  if (input === '-') return docker(...command, 'pageflow', 'backup', '-')
  const name = `pageflow-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}.tar.gz`
  const folder = join(root, 'backups')
  if (!input && !existsSync(folder)) {
    mkdirSync(folder)
    // Clients' data must not end up in a repository.
    writeFileSync(join(folder, '.gitignore'), '*\n')
  }
  let path = resolve(cwd, input ?? folder)
  if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) path = join(path, name)
  if (existsSync(path)) fail(`${path} already exists.`)
  const partial = `${path}.partial`
  const child = spawn('docker', compose(...command, 'pageflow', 'backup', '-'), { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] })
  const ended = new Promise((done) => child.once('close', done))
  try {
    await pipeline(child.stdout, createWriteStream(partial, { mode: 0o600 }))
    const code = await ended
    if (code !== 0) return code
    renameSync(partial, path)
  } finally {
    rmSync(partial, { force: true })
  }
  process.stdout.write(`${path}\n`)
  return 0
}

/** Stops the server, because a restore refuses to work beside it, and starts it again whatever happened. */
async function restore(args) {
  const input = args.find((a) => !a.startsWith('--'))
  if (!input) fail('Use: npm run stack:cli -- restore <path> [--force]')
  const path = resolve(cwd, input)
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) fail(`There is no file at ${path}.`)
  const running = isRunning()
  if (running && (await docker('stop', 'app')) !== 0) return 1
  const child = spawn('docker', compose('run', '--rm', '-T', '--no-deps', 'app', 'pageflow', 'restore', ...args.map((a) => (a === input ? '-' : a))), { cwd: root, stdio: ['pipe', 'inherit', 'inherit'] })
  const ended = new Promise((done) => child.once('close', done))
  // It may refuse before it has read everything. Its exit code says so.
  await pipeline(createReadStream(path), child.stdin).catch(() => undefined)
  const code = await ended
  if (running && (await docker('up', '--detach', '--no-build', '--wait', 'app')) !== 0) return 1
  return code
}

function cli(args) {
  if (args[0] === 'backup') return backup(args.slice(1))
  if (args[0] === 'restore') return restore(args.slice(1))
  if (!isRunning()) fail('The stack isn’t running. Start it with `npm run stack`.')
  return docker('exec', '-T', 'app', 'pageflow', ...args)
}

const commands = { start, stop: () => docker('down'), logs: () => docker('logs', '--follow', '--tail', '200'), cli }
const [command, ...args] = process.argv.slice(2)
checkNode()
checkDocker()
createSecrets()
process.exitCode = await commands[command](args)
