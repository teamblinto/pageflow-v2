import { ApiError, type FormSchema, type FormStatus, type FormVersion, type Id } from '@pageflow/shared'
import { notFound } from '../http/errors'
import type { Services } from '../services'

export interface FormRow {
  id: Id
  public_id: string
  status: FormStatus
  draft: string
  live_version_id: Id | null
  rev: number
  created_by: Id
  created_at: string
  updated_at: string
  deleted_at: string | null
  deleted_by: Id | null
}
export interface VersionRow {
  id: Id
  form_id: Id
  number: number
  schema: string
  created_by: Id
  created_at: string
}
export const parseSchema = (json: string) => JSON.parse(json) as FormSchema
export const toVersion = (r: VersionRow): FormVersion => ({ id: r.id, formId: r.form_id, number: r.number, schema: parseSchema(r.schema), createdAt: r.created_at, createdBy: r.created_by })

export function getForm(s: Services, id: Id): FormRow {
  const row = s.db.one<FormRow>('SELECT * FROM forms WHERE id = ? AND deleted_at IS NULL', id)
  if (!row) throw notFound('form')
  return row
}
export const findVersion = (s: Services, id: Id | null) => (id ? s.db.one<VersionRow>('SELECT * FROM form_versions WHERE id = ?', id) : undefined)

/** The form behind a public link. A deleted form and one that never existed look the same. */
export function openForm(s: Services, publicId: string, closed = 'This form was closed while you were answering.'): { formId: Id; version: FormVersion } {
  const row = s.db.one<FormRow>('SELECT * FROM forms WHERE public_id = ? AND deleted_at IS NULL', publicId)
  const version = findVersion(s, row?.live_version_id ?? null)
  if (!row || !version) throw new ApiError('not_found', 'This form isn’t available.')
  if (row.status !== 'open') throw new ApiError('expired', closed)
  return { formId: row.id, version: toVersion(version) }
}
