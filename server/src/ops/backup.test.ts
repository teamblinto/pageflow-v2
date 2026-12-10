import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { gunzipSync, gzipSync } from 'node:zlib'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setup, tempDir, testConfig, type TestContext } from '../../test/helpers'
import type { Config } from '../config'
import { Db } from '../db'
import { silentLogger } from '../log'
import { createCore, createServices } from '../services'
import { isoIn, newId, nowIso, sha256 } from '../util'
import { collect, END, packText, unpack, type Manifest } from './archive'
import { backup } from './backup'
import { isInUse, restore } from './restore'

let t: TestContext
let target: Config
let cleanups: (() => void)[]

beforeEach(() => {
  t = setup()
  const { dir, remove } = tempDir()
  target = testConfig(dir)
  cleanups = [remove]
})
afterEach(async () => {
  await t.cleanup()
  for (const clean of cleanups) clean()
})

const picture = async (red: number) => new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: red, g: 0, b: 0 } } }).png().toBuffer())
const upload = async (red: number) => t.media.save({ data: await picture(red), source: 'member', userId: t.owner.userId, pdf: false })

async function save(db: Db = t.db): Promise<{ archive: Buffer; problems: string[] }> {
  const chunks: Buffer[] = []
  const to = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk)
      done()
    },
  })
  const { problems } = await backup(t.config, db, to)
  return { archive: Buffer.concat(chunks), problems }
}
const load = (archive: Buffer, o: { force?: boolean; config?: Config } = {}) => restore(o.config ?? target, Readable.from([archive]), { force: o.force ?? false, log: silentLogger })

async function contents(archive: Buffer): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>()
  await unpack(Readable.from([gunzipSync(archive)]), async ({ path, data }) => void files.set(path, await collect(data)))
  return files
}
const pack = (files: Iterable<[string, Buffer | string]>) => gzipSync(Buffer.concat([...[...files].flatMap(([path, data]) => [...packBytes(path, data)]), END]))
/** `packText` writes text as UTF-8. Here bytes have to stay as they are. */
function* packBytes(path: string, data: Buffer | string): Generator<Buffer> {
  const bytes = Buffer.from(data as string)
  const [header, , padding] = packText(path, '\0'.repeat(bytes.length))
  yield header!
  yield bytes
  yield padding!
}
const names = (dir: string) => readdirSync(dir).sort()
function open<T>(config: Config, read: (db: Db) => T): T {
  const db = new Db(config.dbPath)
  try {
    return read(db)
  } finally {
    db.close()
  }
}

describe('backup', () => {
  it('holds the database and stored files of a running server, and no secrets', async () => {
    const file = await upload(200)
    mkdirSync(join(t.config.dataDir, 'inbox'))
    writeFileSync(join(t.config.dataDir, 'inbox', 'mail.json'), 'https://pageflow.test/invite/secret')
    writeFileSync(join(t.config.homeDir, 'claude-token'), 'sk-ant-oat-secret')

    const { archive, problems } = await save()
    const files = await contents(archive)
    expect(problems).toEqual([])
    expect([...files.keys()]).toEqual(['pageflow.db', `media/${file.name}`, 'manifest.json'])
    const manifest = JSON.parse(files.get('manifest.json')!.toString()) as Manifest
    expect(manifest.files).toEqual([
      { path: 'pageflow.db', bytes: files.get('pageflow.db')!.length, sha256: sha256(files.get('pageflow.db')!) },
      { path: `media/${file.name}`, bytes: file.bytes, sha256: file.name.slice(0, 64) },
    ])
    // Its working folder is gone.
    expect(names(t.config.dataDir).filter((n) => n.startsWith('.'))).toEqual([])
  })

  it('takes a new snapshot when a file is deleted at the same moment', async () => {
    const gone = await upload(10)
    const kept = await upload(20)
    // Deletes the row and the file right after the first snapshot, like housekeeping would.
    let snapshots = 0
    const db = new Proxy(t.db, {
      get(real, key) {
        if (key === 'raw')
          return {
            prepare: (sql: string) => {
              const statement = real.raw.prepare(sql)
              if (!sql.startsWith('VACUUM')) return statement
              return {
                run: (path: string) => {
                  statement.run(path)
                  if (++snapshots > 1) return
                  real.run('DELETE FROM media WHERE name = ?', gone.name)
                  rmSync(join(t.config.dataDir, 'media', gone.name))
                },
              }
            },
          }
        const value = Reflect.get(real, key) as unknown
        return typeof value === 'function' ? (value.bind(real) as unknown) : value
      },
    })
    const { archive, problems } = await save(db)
    expect(snapshots).toBe(2)
    expect(problems).toEqual([])
    expect([...(await contents(archive)).keys()]).toEqual(['pageflow.db', `media/${kept.name}`, 'manifest.json'])
    expect((await load(archive)).files).toBe(1)
  })

  it('reports files that were lost or damaged before, and saves the rest', async () => {
    const lost = await upload(30)
    const damaged = await upload(40)
    rmSync(join(t.config.dataDir, 'media', lost.name))
    writeFileSync(join(t.config.dataDir, 'media', damaged.name), 'something else')
    const { archive, problems } = await save()
    expect(problems).toEqual([`media/${lost.name} is missing`, `media/${damaged.name} is damaged`])
    expect((await load(archive)).files).toBe(1)
  })
})

describe('restore', () => {
  it('brings everything back on another machine', async () => {
    const file = await upload(50)
    const project = await t.projects.create(t.owner, { prompt: 'A page' })
    const { archive } = await save()
    const result = await load(archive)
    expect(result).toMatchObject({ files: 1, members: 2, publicPages: 0, aside: null })
    expect(names(target.dataDir)).toEqual(['media', 'pageflow.db'])
    expect(readFileSync(join(target.dataDir, 'media', file.name))).toEqual(readFileSync(join(t.config.dataDir, 'media', file.name)))
    open(target, (db) => {
      expect(db.one('SELECT id FROM projects')).toEqual({ id: project.id })
      expect(db.one("SELECT actor_id, data FROM audit_log WHERE action = 'workspace.restored'")).toEqual({ actor_id: null, data: JSON.stringify({ createdAt: result.createdAt }) })
    })
  })

  it('keeps sessions, links and AI work from coming back to life', async () => {
    t.sessions.create({ userId: t.owner.userId, ip: '', userAgent: '', fresh: true })
    await t.members.invite(t.owner, 'new@pageflow.test')
    const { id: projectId } = await t.projects.create(t.owner, { prompt: 'A page' })
    t.db.insert('share_links', { id: 'sh_1', project_id: projectId, label: 'Client', token_hash: 'x', created_by: t.owner.userId, created_at: nowIso(), expires_at: isoIn(1e9), revoked_at: null })
    t.db.insert('auth_tokens', { token_hash: 'y', kind: 'reset', user_id: t.owner.userId, created_at: nowIso(), expires_at: isoIn(1e9), used_at: null })
    const threadId = newId('th')
    t.db.insert('threads', { id: threadId, kind: 'chat', project_id: null, owner_id: t.owner.userId, title: 'Chat', provider: 'claude', provider_session_id: 'session', created_at: nowIso(), updated_at: nowIso() })
    t.db.insert('runs', { id: 'run_1', thread_id: threadId, kind: 'chat', status: 'queued', model_id: 'claude-opus', started_by: t.owner.userId, started_at: nowIso() })
    t.db.setSetting('ai.limits.claude', {})
    t.db.setSetting('ai.connection.claude', { connection: { status: 'connected' }, retryAt: null })
    // A server that stopped cleanly would go on with the queued run.
    t.db.setSetting('meta.clean', true)

    await load((await save()).archive)
    const db = new Db(target.dbPath)
    const s = createServices(createCore({ config: target, log: silentLogger, db, cleanStart: db.setting<boolean>('meta.clean') ?? true, providers: [] }))
    try {
      expect(db.one('SELECT 1 FROM sessions')).toBeUndefined()
      expect(db.one('SELECT 1 FROM auth_tokens')).toBeUndefined()
      expect(await s.members.invites(t.owner)).toMatchObject([{ email: 'new@pageflow.test', status: 'expired' }])
      expect(db.one<{ expires_at: string }>('SELECT expires_at FROM share_links')!.expires_at <= nowIso()).toBe(true)
      expect(db.one('SELECT provider_session_id FROM threads')).toEqual({ provider_session_id: null })
      for (const key of ['ai.connection.claude', 'ai.limits.claude']) expect(db.setting(key)).toBeUndefined()
      await s.lifecycle.start()
      expect(db.one('SELECT status FROM runs')).toEqual({ status: 'interrupted' })
    } finally {
      await s.lifecycle.stop(5000)
      db.close()
    }
  })

  it('refuses while a server has the database open, also with --force', async () => {
    const { archive } = await save()
    expect(isInUse(t.config.dbPath)).toBe(true)
    await expect(load(archive, { config: t.config, force: true })).rejects.toThrow('Pageflow is running')
    // Asking changes nothing for the server.
    t.db.setSetting('still', 'works')
    expect(t.db.setting('still')).toBe('works')
    expect(t.db.raw.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
    await load(archive)
    expect(isInUse(target.dbPath)).toBe(false)
  })

  it('replaces data only with --force, and moves it aside', async () => {
    const first = await upload(60)
    const { archive } = await save()
    await load(archive)
    open(target, (db) => db.run("UPDATE users SET name = 'Changed' WHERE role = 'owner'"))
    mkdirSync(join(target.dataDir, 'inbox'))

    await expect(load(archive)).rejects.toThrow('Add --force')
    open(target, (db) => expect(db.one("SELECT name FROM users WHERE role = 'owner'")).toEqual({ name: 'Changed' }))

    const { aside } = await load(archive, { force: true })
    expect(names(aside!)).toEqual(['inbox', 'media', 'pageflow.db'])
    expect(names(join(aside!, 'media'))).toEqual([first.name])
    open({ ...target, dbPath: join(aside!, 'pageflow.db') }, (db) => expect(db.one("SELECT name FROM users WHERE role = 'owner'")).toEqual({ name: 'Changed' }))
    open(target, (db) => expect(db.one("SELECT name FROM users WHERE role = 'owner'")).toEqual({ name: 'Olive Owner' }))
    expect(existsSync(join(target.dataDir, 'inbox'))).toBe(false)
  })

  it('replaces a damaged database and its journal', async () => {
    const { archive } = await save()
    mkdirSync(target.dataDir, { recursive: true })
    writeFileSync(target.dbPath, 'not a database, but somebody’s only copy'.repeat(100))
    writeFileSync(`${target.dbPath}-wal`, 'old journal')
    await expect(load(archive)).rejects.toThrow('Add --force')
    const { aside } = await load(archive, { force: true })
    expect(readFileSync(join(aside!, 'pageflow.db'), 'utf8')).toContain('only copy')
    expect(existsSync(`${target.dbPath}-wal`)).toBe(false)
    open(target, (db) => expect(db.one('SELECT count(*) AS n FROM users')).toEqual({ n: 2 }))
  })

  describe('with a bad archive', () => {
    const bad: Record<string, (files: Map<string, Buffer>, archive: Buffer) => Buffer> = {
      'that isn’t one': () => Buffer.from('hello'),
      'that was cut off': (_files, archive) => archive.subarray(0, archive.length - 200),
      'with one changed byte in the file': (files) => {
        const db = files.get('pageflow.db')!
        db[db.length - 1]! ^= 1
        return pack(files)
      },
      'without its manifest': (files) => pack([...files].filter(([path]) => path !== 'manifest.json')),
      'without a file the manifest names': (files) => pack([...files].filter(([path]) => !path.startsWith('media/'))),
      'with a file the manifest doesn’t name': (files) => pack([[`media/${'a'.repeat(64)}.png`, 'x'], ...files]),
      'that writes outside the folder': (files) => pack([['../evil.txt', 'x'], ...files]),
      'that writes to an absolute path': (files) => pack([['/evil.txt', 'x'], ...files]),
      'that hides a path in a media name': (files) => pack([[`media/../../${'a'.repeat(64)}.png`, 'x'], ...files]),
      'that brings a signing key': (files) => pack([['signing.key', 'x'], ...files]),
      'with the same name twice': (files) => pack([['pageflow.db', 'x'], ...files]),
      'made by a newer Pageflow': (files) => {
        const manifest = JSON.parse(files.get('manifest.json')!.toString()) as Manifest
        return pack(files.set('manifest.json', Buffer.from(JSON.stringify({ ...manifest, schemaVersion: 999 }))))
      },
    }
    it.each(Object.entries(bad))('%s: the current data stays as it is', async (_name, change) => {
      await upload(70)
      const { archive } = await save()
      await load(archive)
      const before = names(target.dataDir)
      const database = readFileSync(target.dbPath)
      await expect(load(change(await contents(archive), archive), { force: true })).rejects.toThrow(/damaged|newer Pageflow/)
      expect(names(target.dataDir)).toEqual(before)
      expect(readFileSync(target.dbPath).equals(database)).toBe(true)
      expect(existsSync(join(target.dataDir, '..', 'evil.txt'))).toBe(false)
    })

    it('refuses links and folders', async () => {
      const [header, data, padding] = packText('pageflow.db', 'x')
      header!.write('2', 156)
      await expect(load(gzipSync(Buffer.concat([header!, data!, padding!, END])))).rejects.toThrow('damaged')
      expect(names(target.dataDir)).toEqual([])
    })
  })
})
