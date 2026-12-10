import { createHash } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, renameSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { createGunzip } from 'node:zlib'
import type { Config } from '../config'
import { Db, migrate, schemaVersion } from '../db'
import { migrations } from '../db/migrations'
import type { Logger } from '../log'
import { fileStamp, nowIso } from '../util'
import { collect, damaged, DATABASE, MANIFEST, manifestSchema, MEDIA, unpack, type ArchivedFile, type Manifest } from './archive'
import { Audit } from './audit'
import { linkOrCopy, removeDir, stagingDir } from './backup'

const MAX_MANIFEST = 64 * 1024 * 1024
const SQLITE_BUSY = 5

/**
 * Whether another process has this database open. SQLite leaves WAL mode only for the last
 * connection, and the system drops a lock when its process ends. So this is also right after a
 * crash, and between containers that share a volume, where a file with a process id wouldn't be.
 */
export function isInUse(dbPath: string): boolean {
  if (!existsSync(dbPath)) return false
  const db = new DatabaseSync(dbPath, { timeout: 0 })
  try {
    return db.prepare('PRAGMA journal_mode = DELETE').get()?.['journal_mode'] !== 'delete'
  } catch (e) {
    // A damaged database is a reason to restore, not to refuse. The low byte is the kind of error.
    return ((e as { errcode?: number }).errcode ?? 0) % 256 === SQLITE_BUSY
  } finally {
    db.close()
  }
}
function assertStopped(config: Config): void {
  if (isInUse(config.dbPath)) throw new Error('Pageflow is running. Stop it first, then restore.')
}
/** Nothing can exist before the owner does. Whatever can't be read counts as data. */
function hasData(config: Config): boolean {
  if (!existsSync(config.dbPath)) return false
  const db = new DatabaseSync(config.dbPath)
  try {
    return db.prepare('SELECT 1 FROM users LIMIT 1').get() !== undefined
  } catch {
    return statSync(config.dbPath).size > 0
  } finally {
    db.close()
  }
}

/** Unpacks into an empty folder. Only names a backup can have are written, so nothing lands outside it. */
async function extract(source: Readable, dir: string): Promise<Manifest> {
  mkdirSync(join(dir, 'media'))
  const files = new Map<string, ArchivedFile>()
  let manifest: unknown
  const save = async ({ path, bytes, data }: { path: string; bytes: number; data: AsyncIterable<Buffer> }) => {
    if (manifest !== undefined || files.has(path)) throw damaged()
    if (path === MANIFEST && bytes <= MAX_MANIFEST) {
      manifest = JSON.parse((await collect(data)).toString('utf8'))
      return
    }
    if (path !== DATABASE && !MEDIA.test(path)) throw damaged()
    const hash = createHash('sha256')
    const file = await open(join(dir, path), 'wx', 0o600)
    try {
      for await (const chunk of data) {
        hash.update(chunk)
        await file.writeFile(chunk)
      }
      await file.sync()
    } finally {
      await file.close()
    }
    files.set(path, { path, bytes, sha256: hash.digest('hex') })
  }
  try {
    await pipeline(source, createGunzip(), (unzipped: AsyncIterable<Buffer>) => unpack(unzipped, save))
  } catch (e) {
    throw (e as NodeJS.ErrnoException).code?.startsWith('Z_') || e instanceof SyntaxError ? damaged() : e
  }
  return checked(manifest, files)
}
function checked(input: unknown, files: Map<string, ArchivedFile>): Manifest {
  const { data: manifest } = manifestSchema.safeParse(input)
  if (!manifest) throw damaged()
  const matches = manifest.files.every(({ path, bytes, sha256 }) => files.get(path)?.sha256 === sha256 && files.get(path)?.bytes === bytes)
  if (!matches || manifest.files.length !== files.size || !files.has(DATABASE)) throw new Error('This backup is damaged: its contents don’t match its checksums.')
  return manifest
}

/**
 * Every link and session that a secret opens ends with a restore. Someone may have signed out
 * or revoked a link after the backup was made, and the backup doesn't know.
 */
function closeDoors(db: Db, manifest: Manifest): void {
  const at = nowIso()
  db.tx(() => {
    db.run('DELETE FROM sessions')
    db.run('DELETE FROM auth_tokens')
    // Expired instead of revoked: the owner still sees who was invited and can send a new link.
    db.run('UPDATE invites SET expires_at = ? WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?', at, at)
    db.run('UPDATE share_links SET expires_at = ? WHERE revoked_at IS NULL AND expires_at > ?', at, at)
    // The server then treats runs like after a crash: they wait for a member to continue them.
    db.setSetting('meta.clean', false)
    // Logins and the CLIs' own copies of a chat aren't in a backup. The copies on this machine can know more than the chat does.
    db.run('UPDATE threads SET provider_session_id = NULL')
    db.run("DELETE FROM settings WHERE key LIKE 'ai.connection.%' OR key LIKE 'ai.models.%' OR key LIKE 'ai.limits.%'")
    new Audit(db).record(null, 'workspace.restored', null, { createdAt: manifest.createdAt })
  })
}

/** Proves that the database is whole, and brings it up to date while the old one is still in place. */
function prepare(path: string, manifest: Manifest, log: Logger): Pick<RestoreResult, 'members' | 'publicPages'> {
  const db = new Db(path)
  try {
    const health = db.raw.prepare('PRAGMA integrity_check').get()?.['integrity_check']
    if (health !== 'ok' || db.raw.prepare('PRAGMA foreign_key_check').get() || schemaVersion(db) !== manifest.schemaVersion) throw new Error('The database in this backup is damaged.')
    migrate(db, { log })
    closeDoors(db, manifest)
    const count = (sql: string) => db.one<{ n: number }>(sql)!.n
    const result = {
      members: count('SELECT count(*) AS n FROM users WHERE removed_at IS NULL'),
      publicPages: count("SELECT count(*) AS n FROM page_links WHERE live_publication_id IS NOT NULL AND visibility = 'public'"),
    }
    // Back to one file, because only that one is moved.
    db.raw.exec('PRAGMA journal_mode = DELETE')
    return result
  } finally {
    db.close()
  }
}

/** Windows keeps a file busy for a moment after it was closed, or while it is being scanned. */
async function move(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return renameSync(from, to)
    } catch (e) {
      if (attempt === 10 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
      await sleep(100)
    }
  }
}

/**
 * Changes places. The database goes last and in one step, so until then the old one is what a
 * server would open. The data folder itself stays: in a container, a volume is mounted there.
 */
async function swap(config: Config, staged: string): Promise<string | null> {
  const here = (name: string) => join(config.dataDir, name)
  // A journal of the old database beside the new one would damage it.
  const old = [`${DATABASE}-wal`, `${DATABASE}-shm`, `${DATABASE}-journal`, 'media', 'inbox', 'snapshots'].filter((name) => existsSync(here(name)))
  const hadDatabase = existsSync(config.dbPath)
  const aside = old.length > 0 || hadDatabase ? mkdtempSync(here(`replaced-${fileStamp()}-`)) : null
  const undo: (() => Promise<void>)[] = []
  const moveOver = async (from: string, to: string) => {
    await move(from, to)
    undo.unshift(() => move(to, from))
  }
  try {
    if (aside && hadDatabase) linkOrCopy(config.dbPath, join(aside, DATABASE))
    if (aside) for (const name of old) await moveOver(here(name), join(aside, name))
    await moveOver(join(staged, 'media'), here('media'))
    await move(join(staged, DATABASE), config.dbPath)
  } catch (e) {
    for (const back of undo) await back()
    if (aside) removeDir(aside)
    throw e
  }
  syncFolder(config.dataDir)
  return aside
}
/** Makes the renames survive a power cut. Windows does this by itself. */
function syncFolder(dir: string): void {
  if (process.platform === 'win32') return
  const handle = openSync(dir, 'r')
  fsyncSync(handle)
  closeSync(handle)
}

export interface RestoreResult {
  createdAt: string
  files: number
  members: number
  publicPages: number
  /** Where the data from before is now. Null when there was none. */
  aside: string | null
}

/** Puts a backup in place of the current data. Until the last step everything happens beside it, so a restore that fails changes nothing. */
export async function restore(config: Config, source: Readable, o: { force: boolean; log: Logger }): Promise<RestoreResult> {
  assertStopped(config)
  if (!o.force && hasData(config)) throw new Error('There is already data here. Add --force to replace it. The current data is then moved aside, not deleted.')
  const staged = stagingDir(config, '.restore-')
  try {
    const manifest = await extract(source, staged)
    const newest = Math.max(...migrations.map((m) => m.version))
    if (manifest.schemaVersion > newest) throw new Error(`This backup was made by a newer Pageflow (schema ${manifest.schemaVersion}, this one knows ${newest}). Update Pageflow first.`)
    const found = prepare(join(staged, DATABASE), manifest, o.log)
    // Someone may have started it in the meantime.
    assertStopped(config)
    return { createdAt: manifest.createdAt, files: manifest.files.length - 1, ...found, aside: await swap(config, staged) }
  } finally {
    removeDir(staged)
  }
}
