import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { subscriptionLogin } from '../ai/claude/auth'
import { bundledClaude } from '../ai/claude/cli'
import { CLAUDE_ENV } from '../ai/claude/options'
import { run } from '../ai/cli'
import { CODEX_VERSION } from '../ai/codex/config'
import { childEnv } from '../ai/env'
import type { Config } from '../config'
import { migrations } from '../db/migrations'
import type { Logger } from '../log'
import { createRenderer } from '../renderer'
import type { Services } from '../services'
import { errorText } from '../util'
import { Disk } from './disk'
import { Lifecycle } from './lifecycle'

/** `note` is worth knowing and fine to leave as it is. Only `fail` needs someone to act. */
export interface Finding {
  name: string
  level: 'ok' | 'note' | 'fail'
  text: string
}
type Result = Omit<Finding, 'name'>
const ok = (text: string): Result => ({ level: 'ok', text })
const note = (text: string): Result => ({ level: 'note', text })
const fail = (text: string): Result => ({ level: 'fail', text })

function checkAddresses(config: Config): Result {
  const addresses = [config.app, config.public, config.private].map((site) => site.origin).join(', ')
  return config.production && !config.trustedProxy ? note(`${addresses}. PAGEFLOW_TRUSTED_PROXY isn’t set, so behind a proxy all visitors share one rate limit.`) : ok(addresses)
}

function checkFolders(config: Config): Result {
  for (const dir of [config.dataDir, config.homeDir]) {
    if (!existsSync(dir)) return note(`${dir} doesn’t exist yet. Pageflow creates it when it starts.`)
    try {
      accessSync(dir, constants.R_OK | constants.W_OK)
    } catch {
      return fail(`${dir} can’t be written by this user.`)
    }
  }
  const key = statSync(join(config.homeDir, 'signing.key'), { throwIfNoEntry: false })
  return key && key.size !== 32 ? fail(`The signing key in ${config.homeDir} is damaged. Delete it and start Pageflow again.`) : ok(`${config.dataDir} and ${config.homeDir}`)
}

/** Reads only, so it neither migrates nor creates anything. */
function checkDatabase(config: Config): Result {
  if (!existsSync(config.dbPath)) return note('There is no database yet. Run “setup”.')
  const db = new DatabaseSync(config.dbPath, { readOnly: true, timeout: 5000 })
  try {
    const health = db.prepare('PRAGMA integrity_check').get()?.['integrity_check']
    if (health !== 'ok') return fail(`The database is damaged: ${String(health)}. Restore a backup.`)
    if (db.prepare('PRAGMA foreign_key_check').get()) return fail('The database has rows that point to nothing. Restore a backup.')
    const schema = Number(db.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.['v'])
    const newest = Math.max(...migrations.map((m) => m.version))
    if (schema > newest) return fail(`The database was made by a newer Pageflow (schema ${schema}, this one knows ${newest}). Update Pageflow.`)
    if (schema < newest) return note(`Whole. Schema ${schema} becomes ${newest} at the next start.`)
    const folder = join(config.dataDir, 'media')
    const files = new Set(existsSync(folder) ? readdirSync(folder) : [])
    const missing = db.prepare('SELECT name FROM media').all().filter((row) => !files.has(String(row['name']))).length
    if (missing > 0) return fail(`Whole, but ${missing} uploaded ${missing === 1 ? 'file is' : 'files are'} missing from ${folder}.`)
    if (!db.prepare("SELECT 1 FROM users WHERE role = 'owner' AND removed_at IS NULL").get()) return note(`Whole, schema ${schema}. There is no owner yet. Run “setup” for the link.`)
    return ok(`Whole, schema ${schema}`)
  } finally {
    db.close()
  }
}

function checkDisk(config: Config): Result {
  if (!existsSync(config.dataDir)) return note('Not checked, because there is no data folder yet.')
  const disk = new Disk(config.dataDir, config.diskMinFreeBytes)
  const gigabytes = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`
  return disk.isLow() ? fail(`Only ${gigabytes(disk.free())} free. Uploads are refused below ${gigabytes(config.diskMinFreeBytes)}.`) : ok(`${gigabytes(disk.free())} free`)
}

/** Renders a page, because only that shows that the address, the token and Chromium all work. */
async function checkRenderer(config: Config, log: Logger): Promise<Result> {
  const lifecycle = new Lifecycle(log)
  // This is all it uses. Looking at a page needs no database.
  const renderer = createRenderer({ config, log, lifecycle } as unknown as Services)
  const where = config.renderer.url ?? 'its own process'
  try {
    const { height } = await renderer.render({ html: '<!doctype html><title>Check</title><p style="margin:0;height:900px">', media: [], width: 390, screenshot: false })
    return height >= 900 ? ok(`Chromium works in ${where}`) : fail('Chromium showed an empty page.')
  } catch (e) {
    return fail(`Pages can’t be checked in ${where}, so nothing can be published. ${errorText(e)}`)
  } finally {
    await lifecycle.stop(10_000)
  }
}

/** Never signs in, and asks nobody but the program itself: its only way out is a closed port. */
const NO_WAY_OUT = 'http://127.0.0.1:9'

async function checkClaude(config: Config): Promise<Result> {
  const path = config.ai.claudePath ?? bundledClaude()
  if (!path) return fail('Claude Code isn’t installed for this system. Install the dependencies again, or set PAGEFLOW_CLAUDE_PATH.')
  const cwd = config.ai.claudeConfigDir
  const env = childEnv({ home: join(cwd, 'home'), proxyUrl: NO_WAY_OUT, set: { ...CLAUDE_ENV, CLAUDE_CONFIG_DIR: cwd } })
  const version = await run(path, ['--version'], { env, cwd })
  if (version.code !== 0) return fail(`Claude Code doesn’t start: ${version.stderr.trim().slice(0, 300) || 'it gives no reason'}`)
  const name = `Claude Code ${version.stdout.trim().split(' ')[0]}`
  if (existsSync(join(config.homeDir, 'claude-token'))) return ok(`${name}, connected with a setup token`)
  const status = await run(path, ['auth', 'status', '--json'], { env, cwd })
  try {
    const login = subscriptionLogin(JSON.parse(status.stdout) as Parameters<typeof subscriptionLogin>[0])
    return login ? ok(`${name}, signed in with ${login.plan}`) : note(`${name}, not signed in. The owner can connect it in Settings.`)
  } catch {
    return fail(`${name} doesn’t say whether it is signed in.`)
  }
}

async function checkCodex(config: Config): Promise<Result> {
  const { codexHome: cwd, codexPath } = config.ai
  const env = childEnv({ home: join(cwd, 'home'), proxyUrl: NO_WAY_OUT, set: { CODEX_HOME: cwd, CODEX_DISABLE_UPDATE_CHECK: '1' } })
  const { code, stdout } = await run(codexPath ?? 'codex', ['--version'], { env, cwd })
  const version = /\d+\.\d+\.\d+\S*/.exec(stdout)?.[0]
  if (code !== 0 || !version) return fail('PAGEFLOW_CODEX is on, but Codex isn’t installed.')
  if (version !== CODEX_VERSION) return fail(`Codex ${version} is installed, but Pageflow needs version ${CODEX_VERSION}.`)
  return existsSync(join(cwd, 'auth.json')) ? ok(`Codex ${version}, signed in`) : note(`Codex ${version}, not signed in. The owner can connect it in Settings.`)
}

function reach(host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, timeout: 8000 })
    socket.once('timeout', () => socket.destroy(new Error('no answer')))
    socket.once('error', reject)
    socket.once('connect', () => {
      socket.destroy()
      resolve()
    })
  })
}
async function checkEmail({ mail }: Config): Promise<Result> {
  if (mail.kind === 'inbox') return note(`No SMTP server is set. Emails stay in the local inbox on port ${mail.port}.`)
  if (mail.user && !mail.password) return fail('PAGEFLOW_SMTP_USER is set, but PAGEFLOW_SMTP_PASSWORD_FILE is missing or empty.')
  try {
    await reach(mail.host, mail.port)
    return ok(`${mail.host}:${mail.port} answers. Emails come from ${mail.from}`)
  } catch (e) {
    return fail(`${mail.host}:${mail.port} can’t be reached: ${errorText(e)}`)
  }
}

/** Looks at everything a working server needs. Changes no data, and can run beside the server. */
export async function doctor(config: Config, log: Logger, report: (finding: Finding) => void): Promise<boolean> {
  const checks: Record<string, () => Result | Promise<Result>> = {
    Addresses: () => checkAddresses(config),
    Folders: () => checkFolders(config),
    Database: () => checkDatabase(config),
    Disk: () => checkDisk(config),
    Renderer: () => checkRenderer(config, log),
    Claude: () => checkClaude(config),
    ...(config.ai.codex ? { Codex: () => checkCodex(config) } : {}),
    Email: () => checkEmail(config),
  }
  let healthy = true
  for (const [name, check] of Object.entries(checks)) {
    const result = await Promise.resolve().then(check).catch((e: unknown) => fail(errorText(e)))
    if (result.level === 'fail') healthy = false
    report({ name, ...result })
  }
  return healthy
}
