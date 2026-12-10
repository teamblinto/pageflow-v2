import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import type { Logger } from '../log'
import { fileStamp, nowIso } from '../util'
import { migrations as all, type Migration } from './migrations'

type Value = SQLInputValue | boolean
const bind = (values: Value[]): SQLInputValue[] => values.map((v) => (typeof v === 'boolean' ? Number(v) : v))

/** SQLite with prepared statements, joined transactions and after-commit callbacks. Everything is synchronous. */
export class Db {
  readonly raw: DatabaseSync
  readonly #statements = new Map<string, StatementSync>()
  #pending: (() => void)[] = []
  /** Told about callbacks that fail after a commit. What they follow is already saved, so it can't fail any more. */
  onError: (err: unknown) => void = (err) => console.error(err)

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.raw = new DatabaseSync(path, { timeout: 5000 })
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;')
  }
  #prepare(sql: string): StatementSync {
    let statement = this.#statements.get(sql)
    if (!statement) this.#statements.set(sql, (statement = this.raw.prepare(sql)))
    return statement
  }
  one<T>(sql: string, ...values: Value[]): T | undefined {
    return this.#prepare(sql).get(...bind(values)) as T | undefined
  }
  all<T>(sql: string, ...values: Value[]): T[] {
    return this.#prepare(sql).all(...bind(values)) as T[]
  }
  /** Returns the number of changed rows. */
  run(sql: string, ...values: Value[]): number {
    return Number(this.#prepare(sql).run(...bind(values)).changes)
  }
  /** Inserts one row. Keys are column names and must never come from a request. */
  insert(table: string, row: Record<string, Value>): void {
    const names = Object.keys(row)
    this.run(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, ...Object.values(row))
  }
  /** Takes the write lock at the start. A nested call joins the outer transaction. `fn` must not be async. */
  tx<T>(fn: () => T): T {
    if (this.raw.isTransaction) return fn()
    this.raw.exec('BEGIN IMMEDIATE')
    let result: T
    try {
      result = fn()
      this.raw.exec('COMMIT')
    } catch (e) {
      this.#pending = []
      if (this.raw.isTransaction) this.raw.exec('ROLLBACK')
      throw e
    }
    const pending = this.#pending
    this.#pending = []
    for (const run of pending)
      try {
        run()
      } catch (e) {
        this.onError(e)
      }
    return result
  }
  /** Runs `fn` once the current transaction commits, or now when there is none. */
  afterCommit(fn: () => void): void {
    if (this.raw.isTransaction) this.#pending.push(fn)
    else fn()
  }
  setting<T>(key: string): T | undefined {
    const row = this.one<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)
    return row && (JSON.parse(row.value) as T)
  }
  setSetting(key: string, value: unknown): void {
    this.run('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at', key, JSON.stringify(value), nowIso())
  }
  close(): void {
    this.#statements.clear()
    this.raw.close()
  }
}

/** A consistent copy of the live database. Written beside its final name, so a crash never leaves half a file. */
export function snapshot(db: Db, dir: string, prefix: string, keep = 3): string {
  mkdirSync(dir, { recursive: true })
  let file = join(dir, `${prefix}-${fileStamp()}.db`)
  for (let n = 2; existsSync(file); n++) file = join(dir, `${prefix}-${fileStamp()}-${n}.db`)
  rmSync(`${file}.tmp`, { force: true })
  db.raw.prepare('VACUUM INTO ?').run(`${file}.tmp`)
  renameSync(`${file}.tmp`, file)
  const old = readdirSync(dir)
    .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.db'))
    .map((f) => ({ path: join(dir, f), at: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.at - a.at || b.path.localeCompare(a.path))
  for (const { path } of old.slice(keep)) rmSync(path, { force: true })
  return file
}

export function schemaVersion(db: Db): number {
  if (!db.raw.prepare("SELECT 1 FROM sqlite_master WHERE name = 'schema_migrations'").get()) return 0
  return (db.raw.prepare('SELECT max(version) AS v FROM schema_migrations').get() as { v: number | null }).v ?? 0
}

/** Forward only. A database that holds data is copied first. */
export function migrate(db: Db, o: { snapshotsDir?: string; log?: Logger; migrations?: readonly Migration[] } = {}): number[] {
  const list = o.migrations ?? all
  const current = schemaVersion(db)
  const newest = Math.max(0, ...list.map((m) => m.version))
  if (current > newest) throw new Error(`This database was made by a newer Pageflow (schema ${current}, this one knows ${newest}). Update the app instead of going back.`)
  const pending = list.filter((m) => m.version > current).sort((a, b) => a.version - b.version)
  if (pending.length === 0) return []
  if (current > 0 && o.snapshotsDir) {
    const file = snapshot(db, o.snapshotsDir, 'pre-migration')
    o.log?.info('copied the database before migrating', { file })
  }
  db.raw.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT')
  for (const m of pending) {
    db.tx(() => {
      db.raw.exec(m.sql)
      if (db.raw.prepare('PRAGMA foreign_key_check').get()) throw new Error(`Migration ${m.version} breaks a foreign key.`)
      db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', m.version, nowIso())
    })
    o.log?.info('migrated', { version: m.version, name: m.name })
  }
  return pending.map((m) => m.version)
}
