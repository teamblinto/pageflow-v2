import { ApiError, type Answers, type FormSchema, type Id, type Submission } from '@pageflow/shared'
import { assertOwner, type Actor } from '../http/context'
import { removeVisitorFiles } from '../media/store'
import type { Services } from '../services'
import { getForm, parseSchema } from './rows'

interface Row {
  id: Id
  form_id: Id
  form_version_id: Id
  answers: string
  label: string
  created_at: string
}
const missing = () => new ApiError('not_found', 'This response doesn’t exist.')

const view = (r: Row, schema: FormSchema, usedByProjectIds: Id[]): Submission => ({
  id: r.id,
  formId: r.form_id,
  formVersionId: r.form_version_id,
  schema,
  answers: JSON.parse(r.answers) as Answers,
  label: r.label,
  createdAt: r.created_at,
  usedByProjectIds,
})

/** Newest first. */
export function listSubmissions(s: Services, formId: Id): Submission[] {
  getForm(s, formId)
  const schemas = new Map(s.db.all<{ id: Id; schema: string }>('SELECT id, schema FROM form_versions WHERE form_id = ?', formId).map((v) => [v.id, parseSchema(v.schema)]))
  const projects = s.db.all<{ id: Id; submission_id: Id }>(
    'SELECT p.id, p.submission_id FROM projects p JOIN submissions s ON s.id = p.submission_id WHERE s.form_id = ? AND p.deleted_at IS NULL ORDER BY p.created_at, p.rowid',
    formId,
  )
  const usedBy = Map.groupBy(projects, (p) => p.submission_id)
  return s.db
    .all<Row>('SELECT * FROM submissions WHERE form_id = ? ORDER BY created_at DESC, rowid DESC', formId)
    .map((r) => view(r, schemas.get(r.form_version_id)!, (usedBy.get(r.id) ?? []).map((p) => p.id)))
}

/** A response of a deleted form stays readable from the projects that were made with it, and nowhere else. */
export function getSubmission(s: Services, id: Id): Submission {
  const row = s.db.one<Row & { schema: string; deleted_at: string | null }>(
    'SELECT s.*, v.schema, f.deleted_at FROM submissions s JOIN form_versions v ON v.id = s.form_version_id JOIN forms f ON f.id = s.form_id WHERE s.id = ?',
    id,
  )
  const projects = s.db.all<{ id: Id }>('SELECT id FROM projects WHERE submission_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid', id).map((p) => p.id)
  if (!row || (row.deleted_at && projects.length === 0)) throw missing()
  return view(row, parseSchema(row.schema), projects)
}

/**
 * Deletes a form or one response for good, with what the client uploaded. Projects keep
 * their copy of the answers; the database clears their link to the response.
 */
export function erase(s: Services, what: 'form' | 'submission', id: Id): void {
  const column = what === 'form' ? 'form_id' : 'submission_id'
  const files = s.db.all<{ media_name: string }>(`SELECT media_name FROM form_uploads WHERE ${column} = ?`, id)
  const projects = s.db.all<{ id: Id }>(`SELECT p.id FROM projects p JOIN submissions s ON s.id = p.submission_id WHERE s.${what === 'form' ? 'form_id' : 'id'} = ?`, id)
  s.db.run(`DELETE FROM ${what}s WHERE id = ?`, id)
  removeVisitorFiles(s, files.map((f) => f.media_name))
  for (const project of projects) s.bus.change('projects', project.id)
  s.bus.change('submissions', what === 'submission' ? id : null)
}

/** Also works while the form is in the trash, because a client can ask for this at any time. */
export function purgeSubmission(s: Services, actor: Actor, id: Id): void {
  assertOwner(actor)
  s.db.tx(() => {
    const row = s.db.one<{ form_id: Id }>('SELECT form_id FROM submissions WHERE id = ?', id)
    if (!row) throw missing()
    erase(s, 'submission', id)
    s.audit.record(actor.userId, 'submission.purged', { kind: 'submission', id }, { formId: row.form_id })
    s.bus.change('forms', row.form_id)
  })
}
