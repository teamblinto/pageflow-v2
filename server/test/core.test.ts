import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Bus } from '../src/bus'
import { loadConfig } from '../src/config'
import { Db, migrate, schemaVersion, snapshot } from '../src/db'
import { migrations } from '../src/db/migrations'
import { createLogger } from '../src/log'
import { Signer } from '../src/sign'
import { tempDir } from './helpers'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).reverse().forEach((fn) => fn()))
function database(): { db: Db; dir: string } {
  const { dir, remove } = tempDir()
  const db = new Db(join(dir, 'test.db'))
  cleanups.push(remove, () => db.close())
  return { db, dir }
}

describe('database', () => {
  it('migrates once, and copies a database with data before changing it', () => {
    const { db, dir } = database()
    const snapshotsDir = join(dir, 'snapshots')
    expect(migrate(db, { snapshotsDir })).toEqual(migrations.map((m) => m.version))
    expect(existsSync(snapshotsDir)).toBe(false)
    expect(migrate(db, { snapshotsDir })).toEqual([])
    db.setSetting('keep', 'me')
    const next = [...migrations, { version: 99, name: 'next', sql: 'DELETE FROM settings' }]
    migrate(db, { snapshotsDir, migrations: next })
    const copy = new Db(join(snapshotsDir, readdirSync(snapshotsDir)[0]!))
    expect([copy.setting('keep'), schemaVersion(copy)]).toEqual(['me', migrations.length])
    copy.close()
    expect(() => migrate(db)).toThrow(/newer Pageflow/)
  })

  it('knows which subscription older replies used', () => {
    const { db } = database()
    migrate(db, { migrations: migrations.filter((m) => m.version < 3) })
    const at = new Date().toISOString()
    db.insert('users', { id: 'u', email: 'a@b.c', name: 'A', role: 'owner', joined_at: at })
    for (const id of ['claude-opus', 'codex-default']) db.insert('threads', { id, kind: 'chat', owner_id: 'u', title: '', created_at: at, updated_at: at })
    for (const model of ['claude-opus', 'codex-default']) db.insert('runs', { id: model, thread_id: model, kind: 'chat', status: 'done', model_id: model, started_by: 'u', started_at: at })
    migrate(db, { migrations: migrations.filter((m) => m.version <= 3) })
    expect(db.all('SELECT provider, effort, fast FROM runs ORDER BY id').map((r) => ({ ...(r as object) }))).toEqual([{ provider: 'claude', effort: null, fast: 0 }, { provider: 'codex', effort: null, fast: 0 }])
  })

  it('undoes a migration that fails halfway', () => {
    const { db } = database()
    migrate(db)
    expect(() => migrate(db, { migrations: [...migrations, { version: 99, name: 'bad', sql: 'CREATE TABLE half (a TEXT) STRICT; SELECT nope FROM nowhere;' }] })).toThrow()
    expect(schemaVersion(db)).toBe(migrations.length)
    expect(db.one("SELECT 1 FROM sqlite_master WHERE name = 'half'")).toBeUndefined()
  })

  it('keeps the newest snapshots', () => {
    const { db, dir } = database()
    for (let i = 0; i < 5; i++) snapshot(db, dir, 'copy', 3)
    expect(readdirSync(dir).filter((f) => f.startsWith('copy-'))).toHaveLength(3)
  })

  it('allows one owner and one active account per address', () => {
    const { db } = database()
    migrate(db)
    const add = (id: string, email: string, role: string, removed: string | null = null) => db.insert('users', { id, email, name: id, role, joined_at: '', removed_at: removed })
    add('a', 'a@x.test', 'owner')
    expect(() => add('b', 'b@x.test', 'owner')).toThrow(/UNIQUE/)
    expect(() => add('c', 'a@x.test', 'member')).toThrow(/UNIQUE/)
    add('d', 'd@x.test', 'member', '2026-01-01')
    add('e', 'd@x.test', 'member')
  })

  it('announces changes only when they are committed', () => {
    const { db } = database()
    migrate(db)
    const bus = new Bus(db)
    const seen: string[] = []
    bus.on((e) => e.kind === 'change' && seen.push(e.topic))
    db.tx(() => {
      db.tx(() => bus.change('forms'))
      expect(seen).toEqual([])
    })
    expect(seen).toEqual(['forms'])
    expect(() =>
      db.tx(() => {
        db.setSetting('x', 1)
        bus.change('projects')
        throw new Error('no')
      }),
    ).toThrow('no')
    expect([seen, db.setting('x')]).toEqual([['forms'], undefined])
  })

  it('keeps what is committed, and tells everyone else, when someone who was told fails', () => {
    const { db } = database()
    migrate(db)
    const errors: unknown[] = []
    db.onError = (err) => errors.push(err)
    const problem = new Error('a listener failed')
    const told: string[] = []
    const result = db.tx(() => {
      db.setSetting('x', 1)
      db.afterCommit(() => told.push('first'))
      db.afterCommit(() => {
        throw problem
      })
      db.afterCommit(() => told.push('last'))
      return 'saved'
    })
    expect([result, db.setting('x'), told, errors]).toEqual(['saved', 1, ['first', 'last'], [problem]])
  })
})

describe('configuration', () => {
  it('needs nothing in development and keeps three origins', () => {
    const c = loadConfig({})
    expect([c.app.origin, c.public.origin, c.private.origin]).toEqual(['http://pageflow.localhost:4300', 'http://preview.localhost:4310', 'http://pf.localhost:4310'])
    expect([c.cookieName, c.secureCookies, c.google, c.mail.kind, c.ai.codex]).toEqual(['pageflow', false, null, 'inbox', false])
  })

  const production = { NODE_ENV: 'production', PAGEFLOW_APP_URL: 'https://a.test', PAGEFLOW_PUBLIC_URL: 'https://b.test', PAGEFLOW_PRIVATE_URL: 'https://c.test' }
  it.each([
    ['a missing address', { PAGEFLOW_APP_URL: '' }, /PAGEFLOW_APP_URL is required/],
    ['plain http', { PAGEFLOW_APP_URL: 'http://a.test' }, /must use https/],
    ['a path', { PAGEFLOW_APP_URL: 'https://a.test/app' }, /only a scheme and a host/],
    ['a shared host', { PAGEFLOW_PRIVATE_URL: 'https://b.test' }, /three different hosts/],
    ['a secret in the environment', { PAGEFLOW_SMTP_HOST: 'mail.test', PAGEFLOW_MAIL_FROM: 'a@b.test', PAGEFLOW_SMTP_PASSWORD: 'x' }, /in a file/],
    ['half of Google', { PAGEFLOW_GOOGLE_CLIENT_ID: 'x' }, /needs both/],
  ])('refuses %s', (_name, env, message) => {
    expect(() => loadConfig({ ...production, ...env })).toThrow(message)
  })
  it('can’t loosen rate limits in production', () => {
    expect(loadConfig({ ...production, PAGEFLOW_RATE_LIMIT_SCALE: '100' }).rateLimitScale).toBe(1)
  })
})

describe('signed claims', () => {
  const signer = new Signer(Buffer.alloc(32, 1))
  it('accepts only its own, for the same purpose, in time', () => {
    const { token } = signer.sign('preview', { id: 'a' }, 1000)
    expect(signer.verify('preview', token)).toMatchObject({ id: 'a' })
    expect(signer.verify('page', token)).toBeNull()
    expect(new Signer(Buffer.alloc(32, 2)).verify('preview', token)).toBeNull()
    const other = Buffer.from(JSON.stringify({ id: 'b', exp: Date.now() + 1e6 })).toString('base64url')
    expect(signer.verify('preview', `${other}.${token.split('.')[1]}`)).toBeNull()
    expect(signer.verify('preview', signer.sign('preview', {}, -1).token)).toBeNull()
    for (const junk of ['', '.', 'a.b', 'a.b.c', `${token}.x`]) expect(signer.verify('preview', junk)).toBeNull()
  })
})

it('keeps secrets out of the log', () => {
  const lines: string[] = []
  const log = createLogger({ write: (l) => lines.push(l) })
  log.info('x', { path: '/invite/SECRET1', url: 'https://pf.test/page?share=SECRET2&x=1', nested: { password: 'SECRET3', sessionToken: 'SECRET4', cookie: 'SECRET5' }, answers: { a: 'SECRET6' } })
  log.error('failed at /reset-password/SECRET7', { err: new Error('GET /_v/SECRET8/media/a.png') })
  expect(lines.join('\n')).not.toContain('SECRET')
  expect(lines[0]).toContain('x=1')
})
