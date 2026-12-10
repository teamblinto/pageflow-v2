import { ApiError, type FileAnswer, type Id } from '@pageflow/shared'
import { network } from '../http/security'
import { removeVisitorFiles } from '../media/store'
import type { MediaFile, Services } from '../services'
import { DAY, isoIn, newId, nowIso } from '../util'
import { openForm } from './rows'

/**
 * Files visitors add to a form. A file is stored once however often it is uploaded, so its
 * address can't say whose upload it is. The visitor therefore gets `/media/<name>#<upload>`:
 * the part after `#` can't be guessed, works once and isn't in the stored answer.
 */

const KEEP_WAITING = DAY
/** Files of one form that nobody has sent yet. */
const MAX_WAITING = 500
const MAX_WAITING_BYTES = 500 * 1024 * 1024
/** Per day and network. Even two days' worth leaves most of a form's waiting room to others. */
const DAILY_FILES = 100
const DAILY_BYTES = 150 * 1024 * 1024
const ADDRESS = /^\/media\/([0-9a-f]{64}\.[a-z]+)#([\w-]{1,80})$/

/** Throws when this form takes no files right now. */
export function formForUpload(s: Services, publicId: string): Id {
  const { formId, version } = openForm(s, publicId)
  if (!version.schema.fields.some((f) => f.type === 'file')) throw new ApiError('invalid', 'This form doesn’t take files.')
  const waiting = s.db.one<{ files: number; bytes: number }>(
    'SELECT count(*) AS files, coalesce(sum(m.bytes), 0) AS bytes FROM form_uploads u JOIN media m ON m.name = u.media_name WHERE u.form_id = ? AND u.submission_id IS NULL',
    formId,
  )!
  if (waiting.files >= MAX_WAITING || waiting.bytes >= MAX_WAITING_BYTES) throw new ApiError('rate_limited', 'This form is getting too many files right now. Try again later.')
  return formId
}

/** Only for showing and downloading. Files on disk are never named after it. */
export function cleanFileName(name: string, stored: string): string {
  const ext = stored.slice(stored.lastIndexOf('.') + 1)
  // Formatting characters can make `gnp.exe` read as `exe.png`.
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1).slice(0, 1000).replace(/[\p{C}<>:"|?*]/gu, '').replace(/\s+/g, ' ').replace(/^[.\s]+/, '')
  // The ending always says what the file really is.
  const stem = base.replace(/\.[a-z][a-z\d]{1,4}$/i, '').trim()
  return `${[...stem].slice(0, 120).join('').trim() || 'file'}.${ext}`
}

const toAnswer = (file: Pick<MediaFile, 'name' | 'bytes' | 'mime'>, fileName: string): FileAnswer => ({ name: fileName, size: file.bytes, type: file.mime, url: `/media/${file.name}` })

export async function addUpload(s: Services, publicId: string, input: { name: string; data: Uint8Array; ip: string }): Promise<FileAnswer> {
  const from = network(input.ip)
  const refusal = 'Too many files came from your network today. Try again tomorrow.'
  // Before the work of reading it, so files that are refused count too.
  s.limiter.take(`upload-files:${from}`, DAILY_FILES, DAY, { refusal })
  s.limiter.take(`upload-bytes:${from}`, DAILY_BYTES, DAY, { refusal, amount: input.data.length })
  const file = await s.media.save({ data: input.data, source: 'form', userId: null, pdf: true })
  // An image can come out larger than it went in. One that is refused here goes with the other unused files.
  s.limiter.take(`upload-bytes:${from}`, DAILY_BYTES, DAY, { refusal, amount: Math.max(0, file.bytes - input.data.length) })
  return s.db.tx(() => {
    // The form may have closed while the file was being read.
    const formId = formForUpload(s, publicId)
    const id = newId('up')
    const fileName = cleanFileName(input.name, file.name)
    s.db.insert('form_uploads', { id, form_id: formId, submission_id: null, media_name: file.name, file_name: fileName, created_at: nowIso() })
    const answer = toAnswer(file, fileName)
    return { ...answer, url: `${answer.url}#${id}` }
  })
}

/** Finds uploads of this form that no response has used. Each can be taken once. */
export function waitingUploads(s: Services, formId: Id) {
  const taken = new Set<Id>()
  return {
    take(address: string): FileAnswer | null {
      const [, name, id] = ADDRESS.exec(address) ?? []
      if (!name || !id || taken.has(id)) return null
      const row = s.db.one<{ name: string; bytes: number; mime: string; file_name: string }>(
        'SELECT m.name, m.bytes, m.mime, u.file_name FROM form_uploads u JOIN media m ON m.name = u.media_name WHERE u.id = ? AND u.media_name = ? AND u.form_id = ? AND u.submission_id IS NULL',
        id, name, formId,
      )
      if (!row) return null
      taken.add(id)
      return toAnswer(row, row.file_name)
    },
    /** Call it in the transaction that looked them up. */
    attach(submissionId: Id): void {
      for (const id of taken) s.db.run('UPDATE form_uploads SET submission_id = ? WHERE id = ? AND submission_id IS NULL', submissionId, id)
    },
  }
}

/** Deletes files that were never sent. */
export function cleanUploads(s: Services): void {
  s.db.tx(() => {
    const before = isoIn(-KEEP_WAITING)
    const files = s.db.all<{ media_name: string }>('SELECT media_name FROM form_uploads WHERE submission_id IS NULL AND created_at < ?', before)
    if (files.length === 0) return
    s.db.run('DELETE FROM form_uploads WHERE submission_id IS NULL AND created_at < ?', before)
    removeVisitorFiles(s, files.map((f) => f.media_name))
  })
}
