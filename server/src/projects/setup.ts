import { answersToBrief, ApiError, type Answers, type FormSchema, type Id, type ProjectDraftPatch } from '@pageflow/shared'
import type { Db } from '../db'
import { invalid } from '../http/errors'
import { shortName } from '../library/common'
import { nowIso } from '../util'
import { briefOf, type ProjectRow } from './rows'

export const UNTITLED = 'Untitled project'

/** The version may be used by this project: published for everyone in a template that isn't deleted, or made for this project. */
export function assertUsable(db: Db, projectId: Id, versionId: Id): void {
  const row = db.one<{ project_id: Id | null; deleted_at: string | null }>(
    'SELECT v.project_id, t.deleted_at FROM template_versions v JOIN templates t ON t.id = v.template_id WHERE v.id = ?',
    versionId,
  )
  if (row?.project_id === projectId) return
  if (!row || row.project_id !== null) throw invalid({ templateVersionId: 'This template version doesn’t exist.' })
  if (row.deleted_at !== null) throw invalid({ templateVersionId: 'This template was deleted. Choose another one.' })
}

interface SubmissionRow {
  id: Id
  form_id: Id
  label: string
  answers: string
  schema: string
}
const findSubmission = (db: Db, id: Id) =>
  db.one<SubmissionRow>(
    `SELECT s.id, s.form_id, s.label, s.answers, v.schema FROM submissions s
     JOIN form_versions v ON v.id = s.form_version_id JOIN forms f ON f.id = s.form_id WHERE s.id = ? AND f.deleted_at IS NULL`,
    id,
  )

export function saveDraft(db: Db, userId: Id, row: ProjectRow, rev: number, patch: ProjectDraftPatch): void {
  if (row.status !== 'draft') throw new ApiError('conflict', 'This project has already been built.')
  if (row.draft_rev !== rev) throw new ApiError('conflict', 'Someone else changed this project while you were editing.')
  const brief = briefOf(row)
  let name = patch.name === undefined ? row.name : patch.name.trim() || UNTITLED
  if (patch.prompt !== undefined) brief.prompt = patch.prompt
  if (patch.formId !== undefined && patch.formId !== brief.formId) {
    if (patch.formId !== null && !db.one('SELECT 1 FROM forms WHERE id = ? AND deleted_at IS NULL', patch.formId)) throw invalid({ formId: 'This form doesn’t exist or was deleted.' })
    brief.formId = patch.formId
  }
  if (patch.submissionId === null && brief.submissionId !== null) {
    brief.submissionId = null
    brief.answers = []
  } else if (patch.submissionId && patch.submissionId !== brief.submissionId) {
    const submission = findSubmission(db, patch.submissionId)
    if (!submission) throw invalid({ submissionId: 'This response doesn’t exist or was deleted.' })
    const previous = brief.submissionId === null ? undefined : db.one<{ label: string }>('SELECT label FROM submissions WHERE id = ?', brief.submissionId)
    // The project is named after the client until someone gives it a name.
    if (name === UNTITLED || (previous && shortName(previous.label) === name)) name = shortName(submission.label) || UNTITLED
    brief.submissionId = submission.id
    brief.formId = submission.form_id
    brief.answers = answersToBrief(JSON.parse(submission.schema) as FormSchema, JSON.parse(submission.answers) as Answers)
  }
  if (patch.answers) brief.answers = patch.answers
  const versionId = patch.templateVersionId === undefined ? row.template_version_id : patch.templateVersionId
  if (versionId !== null && versionId !== row.template_version_id) assertUsable(db, row.id, versionId)
  db.run(
    'UPDATE projects SET name = ?, step = ?, brief = ?, submission_id = ?, template_version_id = ?, draft_rev = draft_rev + 1, updated_by = ?, updated_at = ? WHERE id = ?',
    name, patch.step ?? row.step, JSON.stringify(brief), brief.submissionId, versionId, userId, nowIso(), row.id,
  )
}
