import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import { openData } from './boot'
import { loadConfig, type Config } from './config'
import { Db } from './db'
import { createLogger, type Logger } from './log'
import { backup, backupToFile, type BackupResult } from './ops/backup'
import { addDemo } from './ops/demo'
import { doctor } from './ops/doctor'
import { restore } from './ops/restore'
import { createCore, createServices, type Services } from './services'
import { errorText, fileStamp } from './util'

const USAGE = `Usage: pageflow <command>

  setup                     Print a one-time link that creates the owner. It replaces the last one.
  backup [path]             Save the database and all files as one archive. “-” writes it to stdout.
  restore <path> [--force]  Put a backup in place of the current data. “-” reads it from stdin. Stop Pageflow first.
  doctor                    Check the settings, the database, Chromium, the AI programs and email.
  demo                      Add an example form, responses and projects.`

/** Text for people goes to `err`, so standard output carries only results: a link, a path or an archive. */
export interface CliIo {
  err: (line: string) => void
  stdin: Readable
  stdout: Writable
  /** Where relative paths start. */
  cwd: string
}
/** The command itself is wrong, so it helps to show what there is. */
class UsageError extends Error {}

interface Command {
  config: Config
  log: Logger
  io: CliIo
  env: NodeJS.ProcessEnv
  path: string | undefined
  force: boolean
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

async function withServices<T>({ config, log }: Command, work: (s: Services) => T | Promise<T>): Promise<T> {
  const db = openData(config, log)
  const s = createServices(createCore({ config, log, db }))
  try {
    return await work(s)
  } finally {
    await s.lifecycle.stop(15_000)
    db.close()
  }
}

async function runSetup(c: Command): Promise<number> {
  const link = await withServices(c, (s) => s.auth.setupLink())
  if (!link) c.io.err(`This workspace already has an owner. Sign in at ${c.config.app.origin}`)
  else {
    c.io.err('Open this link to create the owner. It works once, within 24 hours:')
    c.io.stdout.write(`${link}\n`)
  }
  return 0
}

function backupPath({ env, io, path: input }: Command): string {
  const name = `pageflow-${fileStamp()}.tar.gz`
  if (input) {
    const path = resolve(io.cwd, input)
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() ? join(path, name) : path
  }
  const dir = resolve(import.meta.dirname, '../..', env['PAGEFLOW_BACKUP_DIR']?.trim() || 'backups')
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
    // Clients' data must not end up in a repository.
    writeFileSync(join(dir, '.gitignore'), '*\n')
  }
  return join(dir, name)
}
async function runBackup(c: Command): Promise<number> {
  const { config, io } = c
  if (!existsSync(config.dbPath)) throw new Error(`There is nothing to back up in ${config.dataDir}.`)
  // Opened without migrating: the server that is using it may still be an older one.
  const db = new Db(config.dbPath)
  let result: BackupResult
  try {
    if (c.path === '-') result = await backup(config, db, io.stdout)
    else {
      const path = backupPath(c)
      if (existsSync(path)) throw new Error(`${path} already exists.`)
      result = await backupToFile(config, db, path)
      io.stdout.write(`${path}\n`)
    }
  } finally {
    db.close()
  }
  for (const problem of result.problems) io.err(`Warning: ${problem}. That was so before this backup.`)
  io.err(`Saved the database and ${plural(result.files, 'file')}. AI logins aren’t included. Keep the backup private: it holds clients’ data.`)
  return 0
}

async function runRestore({ config, log, io, path: input, force }: Command): Promise<number> {
  if (!input) throw new UsageError('Name the backup to restore.')
  const path = resolve(io.cwd, input)
  if (input !== '-' && !statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error(`There is no file at ${path}.`)
  const result = await restore(config, input === '-' ? io.stdin : createReadStream(path), { force, log })
  io.err(`Restored the backup of ${result.createdAt} with ${plural(result.files, 'file')}.`)
  if (result.aside) io.err(`The data from before is in ${result.aside}. Delete that folder when you no longer need it.`)
  io.err('Everyone has to sign in again. Earlier invites, reset links and share links no longer work. Unfinished AI work waits for someone to continue it.')
  io.err(`Whatever changed after the backup is undone. Check the ${plural(result.members, 'member')} and ${plural(result.publicPages, 'public page')}: anyone removed and any page unpublished since then is back.`)
  return 0
}

async function runDoctor({ config, log, io }: Command): Promise<number> {
  const marks = { ok: 'ok  ', note: 'note', fail: 'FAIL' }
  const healthy = await doctor(config, log, ({ name, level, text }) => io.err(`${marks[level]}  ${name.padEnd(9)}  ${text}`))
  io.err(healthy ? 'Pageflow can work here.' : 'Something needs attention.')
  return healthy ? 0 : 1
}

async function runDemo(c: Command): Promise<number> {
  const added = await withServices(c, addDemo)
  c.io.err(added === 0 ? 'The demo was added before. Nothing changed.' : `Added a demo form, its responses and two finished projects. Reload ${c.config.app.origin} to see them.`)
  return 0
}

const COMMANDS: Record<string, { run: (c: Command) => Promise<number>; takes?: 'path' | 'path and force' }> = {
  setup: { run: runSetup },
  backup: { run: runBackup, takes: 'path' },
  restore: { run: runRestore, takes: 'path and force' },
  doctor: { run: runDoctor },
  demo: { run: runDemo },
}

function parse(argv: string[]) {
  try {
    return parseArgs({ args: argv, allowPositionals: true, options: { force: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false } } })
  } catch (e) {
    throw new UsageError(errorText(e))
  }
}

/** Runs one command, also beside a running server. Returns the exit code. */
export async function runCli(argv: string[], io: CliIo, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  try {
    const { values, positionals } = parse(argv)
    const [name = '', path, ...more] = positionals
    if (values.help || name === 'help') {
      io.err(USAGE)
      return 0
    }
    const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined
    if (!command) throw new UsageError(name ? `There is no command “${name}”.` : 'Say what to do.')
    if (more.length > 0 || (path !== undefined && !command.takes) || (values.force && command.takes !== 'path and force')) throw new UsageError(`“${name}” doesn’t take that.`)
    return await command.run({ config: loadConfig(env), log: createLogger({ level: 'warn', write: io.err }), io, env, path, force: values.force })
  } catch (e) {
    // Messages are for the person who typed the command, so there is no stack.
    io.err(errorText(e))
    if (e instanceof UsageError) io.err(`\n${USAGE}`)
    return e instanceof UsageError ? 2 : 1
  }
}

if (process.argv[1] && resolve(process.argv[1]).replace(/\.[jt]s$/, '') === join(import.meta.dirname, 'cli')) {
  const io: CliIo = { err: (line) => void process.stderr.write(`${line}\n`), stdin: process.stdin, stdout: process.stdout, cwd: process.env['INIT_CWD'] ?? process.cwd() }
  const code = await runCli(process.argv.slice(2), io)
  // Whoever reads the output may still be behind.
  process.stdout.write('', () => process.exit(code))
}
