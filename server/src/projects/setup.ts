import { answersToBrief, ApiError, type Answers, type FormSchema, type Id, type ProjectBrief, type ProjectDraftPatch } from '@pageflow/shared'
import type { Db } from '../db'
import type { Actor } from '../http/context'
import { invalid } from '../http/errors'
import { cutAtWord, shortName } from '../library/common'
import { workspaceSettings } from '../members/settings'
import { nowIso } from '../util'
import { linkAuthors, storedBrief, type ProjectRow } from './rows'

const UNTITLED = 'Untitled project'
/** After a word of four letters, so that “Dr. Novak” stays whole. */
const SENTENCE_END = /((?<=[\p{L}\p{N}]{4}["”’)]?)[.!?…]+\s|[。！？]).*$/u

/** The start of the request. The workspace's standard one says nothing about this project. */
export function nameFromPrompt(db: Db, prompt: string): string {
  if (prompt.trim() === workspaceSettings(db).defaultPrompt.trim()) return UNTITLED
  const line = prompt.split('\n').map((text) => text.replace(/^[\s#*•-]+/, '').trimEnd()).find(Boolean) ?? ''
  return cutAtWord(line.replace(SENTENCE_END, ''), 60).replace(/[\s.,;:!?…-]+$/, '') || UNTITLED
}
/** What a project is called until someone names it: the client, or else the request. */
function automaticName(db: Db, { submissionId, prompt }: ProjectBrief): string {
  const response = submissionId === null ? undefined : db.one<{ label: string }>('SELECT label FROM submissions WHERE id = ?', submissionId)
  return shortName(response?.label ?? '') || nameFromPrompt(db, prompt)
}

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
  answers: string
  schema: string
}
const findSubmission = (db: Db, id: Id) =>
  db.one<SubmissionRow>(
    `SELECT s.id, s.form_id, s.answers, v.schema FROM submissions s
     JOIN form_versions v ON v.id = s.form_version_id JOIN forms f ON f.id = s.form_id WHERE s.id = ? AND f.deleted_at IS NULL`,
    id,
  )

export function saveDraft(db: Db, actor: Actor, row: ProjectRow, rev: number, patch: ProjectDraftPatch): void {
  if (row.status !== 'draft') throw new ApiError('conflict', 'This project has already been built.')
  if (row.draft_rev !== rev) throw new ApiError('conflict', 'Someone else changed this project while you were editing.')
  const brief = storedBrief(row)
  const name = patch.name === undefined ? row.name : patch.name.trim()
  const isAutomatic = !name || (patch.name === undefined && [UNTITLED, automaticName(db, brief)].includes(name))
  if (patch.prompt !== undefined) Object.assign(brief, { prompt: patch.prompt, linkAuthors: linkAuthors(patch.prompt, actor, brief) })
  if (patch.formId !== undefined && patch.formId !== brief.formId) {
    if (patch.formId !== null && !db.one('SELECT 1 FROM forms WHERE id = ? AND deleted_at IS NULL', patch.formId)) throw invalid({ formId: 'This form doesn’t exist or was deleted.' })
    brief.formId = patch.formId
    // The response and the answers copied from it belong to the form that was chosen before.
    if (brief.submissionId !== null) Object.assign(brief, { submissionId: null, answers: [] })
  }
  if (patch.submissionId === null && brief.submissionId !== null) {
    brief.submissionId = null
    brief.answers = []
  } else if (patch.submissionId && patch.submissionId !== brief.submissionId) {
    const submission = findSubmission(db, patch.submissionId)
    if (!submission) throw invalid({ submissionId: 'This response doesn’t exist or was deleted.' })
    brief.submissionId = submission.id
    brief.formId = submission.form_id
    brief.answers = answersToBrief(JSON.parse(submission.schema) as FormSchema, JSON.parse(submission.answers) as Answers)
  }
  if (patch.answers) brief.answers = patch.answers
  const versionId = patch.templateVersionId === undefined ? row.template_version_id : patch.templateVersionId
  if (versionId !== null && versionId !== row.template_version_id) assertUsable(db, row.id, versionId)
  db.run(
    'UPDATE projects SET name = ?, step = ?, brief = ?, submission_id = ?, template_version_id = ?, draft_rev = draft_rev + 1, updated_by = ?, updated_at = ? WHERE id = ?',
    isAutomatic ? automaticName(db, brief) : name, patch.step ?? row.step, JSON.stringify(brief), brief.submissionId, versionId, actor.userId, nowIso(), row.id,
  )
}
