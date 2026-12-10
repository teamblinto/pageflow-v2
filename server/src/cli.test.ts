import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { APP, PRIVATE, PUBLIC, tempDir, testConfig } from '../test/helpers'
import { openData, start } from './boot'
import { runCli } from './cli'
import { findChromium } from './renderer/find'
import { silentLogger } from './log'
import { createCore, createServices, type Services } from './services'

let dir: string
let remove: () => void
let env: Record<string, string>

beforeEach(() => {
  ;({ dir, remove } = tempDir())
  env = {
    NODE_ENV: 'production',
    PAGEFLOW_APP_URL: APP,
    PAGEFLOW_PUBLIC_URL: PUBLIC,
    PAGEFLOW_PRIVATE_URL: PRIVATE,
    PAGEFLOW_DATA_DIR: join(dir, 'data'),
    PAGEFLOW_HOME_DIR: join(dir, 'home'),
    PAGEFLOW_BACKUP_DIR: join(dir, 'backups'),
    PAGEFLOW_DISK_MIN_FREE_MB: '0',
  }
})
afterEach(() => remove())

async function cli(args: string[], input?: Buffer) {
  const lines: string[] = []
  const stdout = new PassThrough()
  const chunks: Buffer[] = []
  stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
  const stdin = new PassThrough()
  stdin.end(input)
  const code = await runCli(args, { err: (line) => lines.push(line), stdin, stdout, cwd: dir }, env)
  const output = Buffer.concat(chunks)
  return { code, err: lines.join('\n'), output, out: output.toString() }
}
async function withServices<T>(work: (s: Services) => T | Promise<T>): Promise<T> {
  const config = testConfig(dir)
  const db = openData(config, silentLogger)
  const s = createServices(createCore({ config, log: silentLogger, db }))
  try {
    return await work(s)
  } finally {
    await s.lifecycle.stop(5000)
    db.close()
  }
}
const addOwner = () =>
  withServices((s) => {
    const { id } = s.users.create({ name: 'Olive', email: 'olive@example.com', role: 'owner' })
    s.templates.addSamples(id)
  })

describe('the command line', () => {
  it('explains itself and refuses what it doesn’t know', async () => {
    expect(await cli(['--help'])).toMatchObject({ code: 0, out: '', err: expect.stringContaining('Usage') as string })
    for (const args of [[], ['nonsense'], ['constructor'], ['setup', 'extra'], ['backup', '--force'], ['doctor', '--what'], ['restore']]) expect((await cli(args)).code).toBe(2)
    expect(existsSync(join(dir, 'data'))).toBe(false)
  })
  it('says which setting is wrong', async () => {
    env['PAGEFLOW_APP_URL'] = 'http://example.com'
    expect(await cli(['setup'])).toMatchObject({ code: 1, out: '', err: expect.stringContaining('PAGEFLOW_APP_URL must use https') as string })
  })
})

describe('setup', () => {
  it('prints a link that works once, beside a running server, until there is an owner', async () => {
    const free = createServer()
    const port = await new Promise<number>((resolve) => free.listen(0, '127.0.0.1', () => resolve((free.address() as AddressInfo).port)))
    await new Promise((resolve) => free.close(resolve))
    const running = await start(testConfig(dir, { PAGEFLOW_PORT: String(port), PAGEFLOW_INBOX_PORT: '0' }), { providers: [], log: silentLogger })
    const rc = { maybeActor: null, ip: '' } as Parameters<Services['auth']['checkSetupToken']>[0]
    const token = (out: string) => out.trim().split('/setup/')[1]!
    const check = async (link: string) => running.services.auth.checkSetupToken(rc, token(link))
    try {
      const first = await cli(['setup'])
      expect(first.out).toMatch(/^https:\/\/pageflow\.test\/setup\/[\w-]{43}\n$/)
      await expect(check(first.out)).resolves.toBeDefined()
      const second = await cli(['setup'])
      await expect(check(first.out)).rejects.toThrow('expired')
      await expect(check(second.out)).resolves.toBeDefined()
      running.services.users.create({ name: 'Olive', email: 'olive@example.com', role: 'owner' })
      expect(await cli(['setup'])).toMatchObject({ code: 0, out: '', err: expect.stringContaining('already has an owner') as string })
    } finally {
      await running.stop('test')
    }
  })
})

describe('backup and restore', () => {
  it('has nothing to save before the first start', async () => {
    expect(await cli(['backup'])).toMatchObject({ code: 1, out: '', err: expect.stringContaining('nothing to back up') as string })
    expect(existsSync(join(dir, 'data'))).toBe(false)
  })

  it('saves to a folder that Git ignores, and restores from there', async () => {
    await addOwner()
    const saved = await cli(['backup'])
    expect(saved.code).toBe(0)
    const path = saved.out.trim()
    expect(path).toMatch(/pageflow-\d{8}T\d{6}Z\.tar\.gz$/)
    expect(readdirSync(join(dir, 'backups')).sort()).toEqual(['.gitignore', path.slice(join(dir, 'backups').length + 1)])
    expect(readFileSync(join(dir, 'backups', '.gitignore'), 'utf8')).toBe('*\n')

    expect(await cli(['restore', path])).toMatchObject({ code: 1, err: expect.stringContaining('--force') as string })
    rmSync(join(dir, 'data'), { recursive: true })
    const restored = await cli(['restore', path])
    expect(restored).toMatchObject({ code: 0, out: '', err: expect.stringContaining('Check the 1 member and 0 public pages') as string })
    expect(await withServices((s) => s.users.owner()?.email)).toBe('olive@example.com')
  })

  it('takes a name, and never writes over a backup', async () => {
    await addOwner()
    mkdirSync(join(dir, 'mine'))
    expect((await cli(['backup', 'mine'])).out).toContain(join(dir, 'mine', 'pageflow-'))
    expect((await cli(['backup', 'one.tar.gz'])).out.trim()).toBe(join(dir, 'one.tar.gz'))
    expect(await cli(['backup', 'one.tar.gz'])).toMatchObject({ code: 1, err: expect.stringContaining('already exists') as string })
    expect(await cli(['restore', 'two.tar.gz'])).toMatchObject({ code: 1, err: expect.stringContaining('There is no file') as string })
  })

  it('works through pipes, with nothing but the archive in standard output', async () => {
    await addOwner()
    const saved = await cli(['backup', '-'])
    expect(saved.code).toBe(0)
    expect([...saved.output.subarray(0, 2)]).toEqual([0x1f, 0x8b])
    rmSync(join(dir, 'data'), { recursive: true })
    expect((await cli(['restore', '-'], saved.output)).code).toBe(0)
    expect(await withServices((s) => s.users.owner()?.email)).toBe('olive@example.com')
  })
})

describe('demo', () => {
  it('needs an owner', async () => {
    expect(await cli(['demo'])).toMatchObject({ code: 1, err: expect.stringContaining('There is no owner yet') as string })
  })

  it('adds finished work once, without an AI, and leaves it deleted', async () => {
    await addOwner()
    expect((await cli(['demo'])).code).toBe(0)
    await withServices(async (s) => {
      const owner = { userId: s.users.owner()!.id, role: 'owner', name: 'Olive' } as const
      expect(await s.forms.list(owner)).toMatchObject([{ status: 'open', responseCount: 3 }])
      const projects = await s.projects.list(owner)
      expect(projects.map((p) => [p.name, p.status, p.templateName, p.clientName]).sort()).toEqual([
        ['Fernhill Physio', 'ready', 'Lead generation', 'Fernhill Physio'],
        ['Tallybird', 'ready', 'Lead generation', 'Tallybird'],
      ])
      for (const { id } of projects) {
        const project = await s.projects.get(owner, id)
        expect(project.checks).toEqual([])
        expect(await s.threads.get(owner, project.buildThreadId!)).toMatchObject({ messages: [], activeRun: null })
      }
      expect(s.db.one('SELECT 1 FROM runs')).toBeUndefined()
      await s.projects.remove(owner, projects[0]!.id)
    })
    expect(await cli(['demo'])).toMatchObject({ code: 0, err: expect.stringContaining('added before') as string })
    expect(await withServices((s) => s.db.one('SELECT count(*) AS n FROM projects WHERE deleted_at IS NULL'))).toEqual({ n: 1 })
  })
})

describe('doctor', () => {
  const line = (err: string, name: string) => err.split('\n').find((l) => l.slice(6).startsWith(name))
  // Programs that don't exist are found missing at once, so these tests start nothing.
  beforeEach(() => {
    env['PAGEFLOW_CLAUDE_PATH'] = join(dir, 'no-claude')
    env['PAGEFLOW_CHROMIUM_PATH'] = join(dir, 'no-chromium')
  })

  it('changes nothing and tells problems from notes', async () => {
    const { code, out, err } = await cli(['doctor'])
    expect(code).toBe(1)
    expect(out).toBe('')
    expect(line(err, 'Database')).toMatch(/^note .*no database yet/)
    expect(line(err, 'Renderer')).toMatch(/^FAIL/)
    expect(line(err, 'Claude')).toMatch(/^FAIL .*doesn’t start/)
    expect(line(err, 'Email')).toMatch(/^note .*local inbox/)
    expect(existsSync(join(dir, 'data'))).toBe(false)
  })
  it('finds damage, missing files and a newer schema', async () => {
    await addOwner()
    const database = async () => line((await cli(['doctor'])).err, 'Database')
    expect(await database()).toMatch(/^ok .*schema/)
    await withServices((s) => s.db.insert('media', { name: `${'a'.repeat(64)}.png`, mime: 'image/png', bytes: 1, width: 1, height: 1, source: 'member', created_by: null, created_at: '' }))
    expect(await database()).toMatch(/^FAIL .*1 uploaded file is missing/)
    await withServices((s) => s.db.insert('schema_migrations', { version: 999, applied_at: '' }))
    expect(await database()).toMatch(/^FAIL .*newer Pageflow/)
    writeFileSync(join(dir, 'data', 'pageflow.db'), 'broken'.repeat(1000))
    expect(await database()).toMatch(/^FAIL/)
  })
  it('needs an SMTP server that answers', async () => {
    const smtp = createServer((socket) => socket.end())
    const port = await new Promise<number>((resolve) => smtp.listen(0, '127.0.0.1', () => resolve((smtp.address() as AddressInfo).port)))
    Object.assign(env, { PAGEFLOW_SMTP_HOST: '127.0.0.1', PAGEFLOW_SMTP_PORT: String(port), PAGEFLOW_MAIL_FROM: 'Pageflow <hello@example.com>' })
    expect(line((await cli(['doctor'])).err, 'Email')).toMatch(/^ok/)
    env['PAGEFLOW_SMTP_USER'] = 'someone'
    expect(line((await cli(['doctor'])).err, 'Email')).toMatch(/^FAIL .*PASSWORD_FILE/)
    delete env['PAGEFLOW_SMTP_USER']
    await new Promise((resolve) => smtp.close(resolve))
    expect(line((await cli(['doctor'])).err, 'Email')).toMatch(/^FAIL .*can’t be reached/)
  })

  const chromium = findChromium(process.env['PAGEFLOW_CHROMIUM_PATH'] ?? null)
  it.skipIf(!chromium)('is happy with a signed-out AI', async () => {
    await addOwner()
    delete env['PAGEFLOW_CLAUDE_PATH']
    env['PAGEFLOW_CHROMIUM_PATH'] = chromium!
    const { code, err } = await cli(['doctor'])
    expect(line(err, 'Renderer')).toMatch(/^ok/)
    expect(line(err, 'Claude')).toMatch(/^note .*not signed in/)
    expect(code).toBe(0)
  }, 60_000)
})
