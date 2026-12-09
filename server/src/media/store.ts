import { randomBytes } from 'node:crypto'
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { open, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { ApiError } from '@pageflow/shared'
import { notFound } from '../http/errors'
import type { Media, MediaFile, Services } from '../services'
import { DAY, HOUR, isoIn, nowIso, sha256 } from '../util'
import { checkPdf, encodeImage, identify, type Encoded, type Kind } from './image'
import { findUnused } from './uses'

export const MAX_FILE = 5 * 1024 * 1024
/** Long enough for an upload to end up in saved content. */
const KEEP_UNUSED = 7 * DAY
const NAME = /^[0-9a-f]{64}\.(png|jpg|webp|gif|pdf)$/
const TEMP = /^\.[0-9a-f]{16}\.tmp$/

const folder = (s: Services) => join(s.config.dataDir, 'media')
const pathOf = (s: Services, name: string) => join(folder(s), name)
const toFile = (row: Omit<MediaFile, 'url'>): MediaFile => ({ name: row.name, url: `/media/${row.name}`, mime: row.mime, bytes: row.bytes, width: row.width, height: row.height })

export const fileTooLarge = (pdf: boolean) => new ApiError('invalid', pdf ? 'Files can be up to 5 MB.' : 'Images can be up to 5 MB.')
function kindOf(data: Uint8Array, pdf: boolean): Kind {
  if (data.length === 0) throw new ApiError('invalid', 'This file is empty.')
  if (data.length > MAX_FILE) throw fileTooLarge(pdf)
  const kind = identify(data)
  // The same types as in the two upload fields.
  if (!kind || kind === (pdf ? 'avif' : 'pdf')) throw new ApiError('invalid', pdf ? 'Use a PNG, JPG, WebP, GIF or PDF file.' : 'Use a PNG, JPG, WebP, GIF or AVIF image.')
  return kind
}

/** Visitors' images that wait to be decoded. Each holds up to 5 MB. */
const MAX_VISITOR_QUEUE = 20
/** Decoding takes a lot of memory, so only a few images are open at the same time. */
function slots(count: number, maxWaiting = Infinity) {
  let free = count
  const waiting: (() => void)[] = []
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (free > 0) free--
    else if (waiting.length >= maxWaiting) throw new ApiError('rate_limited', 'Many files are arriving right now. Try again in a minute.')
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else free++
    }
  }
}

async function writeTemp(dir: string, data: Uint8Array): Promise<string> {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `.${randomBytes(8).toString('hex')}.tmp`)
  const file = await open(path, 'wx', 0o600)
  try {
    await file.writeFile(data)
    await file.sync()
  } catch (err) {
    await file.close()
    await rm(path, { force: true })
    throw err
  }
  await file.close()
  return path
}
/** Makes a rename survive a power cut. Windows does this by itself. */
function syncFolder(dir: string): void {
  if (process.platform === 'win32') return
  const handle = openSync(dir, 'r')
  try {
    fsyncSync(handle)
  } finally {
    closeSync(handle)
  }
}

export function createMedia(s: Services): Media {
  // Apart, so however much strangers send, members don't wait for it.
  const decode = { member: slots(2), form: slots(1, MAX_VISITOR_QUEUE) }
  const isStored = (name: string, bytes: number) => statSync(pathOf(s, name), { throwIfNoEntry: false })?.size === bytes

  async function store(file: Encoded, source: 'member' | 'form', userId: string | null): Promise<MediaFile> {
    const row = { name: `${sha256(file.data)}.${file.ext}`, mime: file.mime, bytes: file.data.length, width: file.width, height: file.height }
    const temp = isStored(row.name, row.bytes) ? null : await writeTemp(folder(s), file.data)
    // From here on nothing waits, so housekeeping can't remove the file before its row is there.
    try {
      s.db.tx(() => {
        if (temp && !isStored(row.name, row.bytes)) {
          renameSync(temp, pathOf(s, row.name))
          syncFolder(folder(s))
        }
        // A repeated upload counts as new. Once a member has uploaded it, it is no longer only a visitor's file.
        s.db.run(
          `INSERT INTO media (name, mime, bytes, width, height, source, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (name) DO UPDATE SET created_at = excluded.created_at, created_by = coalesce(created_by, excluded.created_by), source = CASE excluded.source WHEN 'member' THEN 'member' ELSE source END`,
          row.name, row.mime, row.bytes, row.width, row.height, source, userId, nowIso(),
        )
      })
    } finally {
      if (temp) rmSync(temp, { force: true })
    }
    return toFile(row)
  }

  const find = (name: string): MediaFile | null => {
    const row = NAME.test(name) ? s.db.one<Omit<MediaFile, 'url'>>('SELECT * FROM media WHERE name = ?', name) : undefined
    return row ? toFile(row) : null
  }

  s.lifecycle.every('unused files', DAY, () => void cleanMedia(s))
  return {
    async save({ data, source, userId, pdf }) {
      const kind = kindOf(data, pdf)
      s.disk.assertSpace()
      return store(kind === 'pdf' ? checkPdf(data) : await decode[source](() => encodeImage(data, kind)), source, userId)
    },
    find,
    async read(name) {
      if (!find(name)) throw notFound('file')
      return readFile(pathOf(s, name)).catch((err: unknown) => {
        s.log.error('a stored file can’t be read', { name, err })
        throw notFound('file')
      })
    },
  }
}

/** A file that can't be deleted now loses its row all the same. `cleanMedia` finds it later. */
function unlink(s: Services, names: Iterable<string>): void {
  for (const name of names) {
    try {
      rmSync(pathOf(s, name), { force: true })
    } catch (err) {
      s.log.warn('a file couldn’t be deleted', { name, err })
    }
  }
}
function removeUnused(s: Services, names: string[]): string[] {
  if (names.length === 0) return []
  return s.db.tx(() => {
    const unused = [...findUnused(s.db, names)]
    for (const name of unused) s.db.run('DELETE FROM media WHERE name = ?', name)
    s.db.afterCommit(() => unlink(s, unused))
    return unused
  })
}

/**
 * Deletes files at once that only came in through a form and that nothing uses any more.
 * Call it after deleting the uploads. Anything a member uploaded too waits for `cleanMedia`,
 * because it may be on a page that isn't saved yet.
 */
export function removeVisitorFiles(s: Services, names: string[]): void {
  removeUnused(s, [...new Set(names)].filter((name) => s.db.one("SELECT 1 FROM media WHERE name = ? AND source = 'form'", name)))
}

/** Deletes files that nothing has used for a while, and what a crash left behind. Returns their names. */
export function cleanMedia(s: Services): string[] {
  const old = Date.now() - KEEP_UNUSED
  const names = s.db.all<{ name: string }>('SELECT name FROM media WHERE created_at < ?', isoIn(-KEEP_UNUSED)).map((r) => r.name)
  mkdirSync(folder(s), { recursive: true })
  for (const entry of readdirSync(folder(s))) {
    const changed = statSync(pathOf(s, entry), { throwIfNoEntry: false })?.mtimeMs ?? Infinity
    if (TEMP.test(entry) && changed < Date.now() - HOUR) unlink(s, [entry])
    else if (NAME.test(entry) && changed < old && !s.db.one('SELECT 1 FROM media WHERE name = ?', entry)) names.push(entry)
  }
  const removed = removeUnused(s, names)
  if (removed.length > 0) s.log.info('deleted unused files', { count: removed.length })
  return removed
}
