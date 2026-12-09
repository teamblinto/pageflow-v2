import { ApiError, type Answers, type Id, type Submission, type SubmissionSummary } from '@pageflow/shared'
import { assertOwner, type Actor } from '../http/context'
import { removeVisitorFiles } from '../media/store'
import type { Services } from '../services'
import { getForm, parseSchema } from './rows'

/** Far more than an agency's form gets, and still little enough to list and back up. */
const MAX_RESPONSES = 10_000
const MAX_FORM_BYTES = 200 * 1024 * 1024

interface Row {
  id: Id
  form_id: Id
  form_version_id: Id
  label: string
  created_at: string
}
const missing = () => new ApiError('not_found', 'This response doesn’t exist.')

/** Throws when a form has taken all it can. Deleting responses makes room again. */
export function assertRoom(s: Services, formId: Id): void {
  // Unlike `length`, this doesn't read the answers.
  const { responses, bytes } = s.db.one<{ responses: number; bytes: number }>('SELECT count(*) AS responses, coalesce(sum(octet_length(answers)), 0) AS bytes FROM submissions WHERE form_id = ?', formId)!
  if (responses >= MAX_RESPONSES || bytes >= MAX_FORM_BYTES) throw new ApiError('expired', 'This form is full and can’t take more responses. Contact the person who gave you the link.')
}

const summary = (r: Row, usedByProjectIds: Id[]): SubmissionSummary => ({
  id: r.id,
  formId: r.form_id,
  formVersionId: r.form_version_id,
  label: r.label,
  createdAt: r.created_at,
  usedByProjectIds,
})

/** Newest first. Never selects the answers: all of a form's together can be 200 MB. */
export function listSubmissions(s: Services, formId: Id): SubmissionSummary[] {
  getForm(s, formId)
  const projects = s.db.all<{ id: Id; submission_id: Id }>(
    'SELECT p.id, p.submission_id FROM projects p JOIN submissions s ON s.id = p.submission_id WHERE s.form_id = ? AND p.deleted_at IS NULL ORDER BY p.created_at, p.rowid',
    formId,
  )
  const usedBy = Map.groupBy(projects, (p) => p.submission_id)
  return s.db
    .all<Row>('SELECT id, form_id, form_version_id, label, created_at FROM submissions WHERE form_id = ? ORDER BY created_at DESC, rowid DESC', formId)
    .map((r) => summary(r, (usedBy.get(r.id) ?? []).map((p) => p.id)))
}

/** A response of a deleted form stays readable from the projects that were made with it, and nowhere else. */
export function getSubmission(s: Services, id: Id): Submission {
  const row = s.db.one<Row & { answers: string; schema: string; deleted_at: string | null }>(
    'SELECT s.*, v.schema, f.deleted_at FROM submissions s JOIN form_versions v ON v.id = s.form_version_id JOIN forms f ON f.id = s.form_id WHERE s.id = ?',
    id,
  )
  const projects = s.db.all<{ id: Id }>('SELECT id FROM projects WHERE submission_id = ? AND deleted_at IS NULL ORDER BY created_at, rowid', id).map((p) => p.id)
  if (!row || (row.deleted_at && projects.length === 0)) throw missing()
  return { ...summary(row, projects), schema: parseSchema(row.schema), answers: JSON.parse(row.answers) as Answers }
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
