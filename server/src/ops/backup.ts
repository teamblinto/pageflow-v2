import { copyFileSync, createWriteStream, linkSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable, type Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import type { Config } from '../config'
import { snapshot, type Db } from '../db'
import { DAY, nowIso } from '../util'
import { DATABASE, END, MANIFEST, packFile, packText, type Manifest } from './archive'

const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'

/** A working folder on the same disk as the data. Also removes the ones that killed commands left behind. */
export function stagingDir(config: Config, prefix: '.backup-' | '.restore-'): string {
  mkdirSync(config.dataDir, { recursive: true })
  for (const name of readdirSync(config.dataDir)) {
    const path = join(config.dataDir, name)
    if (name.startsWith(prefix) && statSync(path).mtimeMs < Date.now() - DAY) rmSync(path, { recursive: true, force: true })
  }
  return mkdtempSync(join(config.dataDir, prefix))
}
export const removeDir = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })

/** A second name for the same bytes, so nothing is copied. Some file systems can't do that. */
export function linkOrCopy(from: string, to: string): void {
  try {
    linkSync(from, to)
  } catch (e) {
    if (isMissing(e)) throw e
    copyFileSync(from, to)
  }
}

interface Staged {
  database: string
  schemaVersion: number
  media: string[]
  missing: string[]
}
/**
 * Holds on to one moment of a server that may be running. Files are written before their row
 * and deleted after it, so every row of a snapshot has its file until housekeeping removes
 * both. When that happens right here, the next snapshot doesn't have the row any more.
 */
function stage(config: Config, db: Db, dir: string): Staged {
  for (;;) {
    const database = snapshot(db, dir, 'database', 1)
    const copy = new DatabaseSync(database, { readOnly: true })
    const names = copy.prepare('SELECT name FROM media ORDER BY name').all().map((row) => String(row['name']))
    const schemaVersion = Number(copy.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.['v'])
    copy.close()
    const folder = mkdtempSync(join(dir, 'media-'))
    const missing: string[] = []
    const again = names.some((name) => {
      try {
        linkOrCopy(join(config.dataDir, 'media', name), join(folder, name))
        return false
      } catch (e) {
        if (!isMissing(e)) throw e
        missing.push(name)
        return !db.one('SELECT 1 FROM media WHERE name = ?', name)
      }
    })
    if (!again) return { database, schemaVersion, media: names.filter((name) => !missing.includes(name)).map((name) => join(folder, name)), missing }
    removeDir(folder)
  }
}

export interface BackupResult {
  files: number
  /** Files that were already gone or damaged before this backup. */
  problems: string[]
}

/**
 * Writes the database and every stored file as one archive, also while the server works. Only
 * those: the signing key and AI logins are in another folder, and the local inbox holds links
 * that still open something.
 */
export async function backup(config: Config, db: Db, to: Writable): Promise<BackupResult> {
  const dir = stagingDir(config, '.backup-')
  try {
    const createdAt = nowIso()
    const { database, schemaVersion, media, missing } = stage(config, db, dir)
    const manifest: Manifest = { format: 1, version: config.version, schemaVersion, createdAt, files: [] }
    const problems = missing.map((name) => `media/${name} is missing`)
    async function* contents() {
      yield* packFile(DATABASE, database, (file) => manifest.files.push(file))
      for (const source of media) {
        yield* packFile(`media/${basename(source)}`, source, (file) => {
          manifest.files.push(file)
          if (!basename(source).startsWith(file.sha256)) problems.push(`${file.path} is damaged`)
        })
      }
      yield* packText(MANIFEST, JSON.stringify(manifest, null, 2))
      yield END
    }
    await pipeline(Readable.from(contents(), { objectMode: false }), createGzip(), to)
    return { files: media.length, problems }
  } finally {
    removeDir(dir)
  }
}

/** Written beside its final name, so a file with that name is always complete. Readable only by this user. */
export async function backupToFile(config: Config, db: Db, path: string): Promise<BackupResult> {
  mkdirSync(dirname(path), { recursive: true })
  const partial = `${path}.partial`
  rmSync(partial, { force: true })
  try {
    const result = await backup(config, db, createWriteStream(partial, { mode: 0o600, flags: 'wx', flush: true }))
    renameSync(partial, path)
    return result
  } catch (e) {
    rmSync(partial, { force: true })
    throw e
  }
}
