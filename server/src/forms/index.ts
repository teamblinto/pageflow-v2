import { ApiError, MAX, type FormDetail, type FormSchema, type FormSummary, type Id } from '@pageflow/shared'
import { invalid, notFound } from '../http/errors'
import type { Actor } from '../http/context'
import { network } from '../http/security'
import { workspaceSettings } from '../members/settings'
import type { Services } from '../services'
import { DAY, HOUR, newId, nowIso } from '../util'
import { checkAnswers, labelOf } from './answers'
import { createFormLibrary } from './library'
import { findVersion, getForm, openForm, parseSchema, toVersion, type FormRow } from './rows'
import { checkDraft, checkPublishable, newSchema } from './schema'
import { assertRoom, getSubmission, listSubmissions, purgeSubmission } from './submissions'
import { cleanUploads, waitingUploads } from './uploads'

const COPY = ' (copy)'
/** Of one response, as it is stored. */
const MAX_ANSWERS = 200_000
/** Per day, form and network: plenty for an office, and far too little to fill a form. */
const DAILY_RESPONSES = 100
const DAILY_BYTES = 5 * 1024 * 1024

type SummaryRow = FormRow & { responses: number; last_response_at: string | null }
/** Everything a list needs in one query. `submissions_list` covers the two lookups. */
const SUMMARY = `SELECT f.*, (SELECT count(*) FROM submissions WHERE form_id = f.id) AS responses,
  (SELECT max(created_at) FROM submissions WHERE form_id = f.id) AS last_response_at FROM forms f WHERE f.deleted_at IS NULL`

function toSummary(r: SummaryRow): FormSummary {
  const draft = parseSchema(r.draft)
  return {
    id: r.id,
    publicId: r.public_id,
    title: draft.title,
    status: r.status,
    questionCount: draft.fields.filter((f) => f.type !== 'section').length,
    responseCount: r.responses,
    lastResponseAt: r.last_response_at,
    updatedAt: r.updated_at,
    createdBy: r.created_by,
  }
}

export function createForms(s: Services): Pick<Services, 'forms' | 'publicForms'> {
  const { db, bus, audit } = s

  function detail(id: Id): FormDetail {
    const row = db.one<SummaryRow>(`${SUMMARY} AND f.id = ?`, id)
    if (!row) throw notFound('form')
    const live = findVersion(s, row.live_version_id)
    return { ...toSummary(row), draft: parseSchema(row.draft), live: live ? toVersion(live) : null, hasUnpublishedChanges: live !== undefined && live.schema !== row.draft, rev: row.rev }
  }
  function add(actor: Actor, draft: FormSchema): FormDetail {
    return db.tx(() => {
      const id = newId('form')
      const now = nowIso()
      // The link's id is random by itself, so it says nothing about the form's own id.
      db.insert('forms', { id, public_id: newId('f').slice(2), status: 'draft', draft: JSON.stringify(checkDraft(draft)), live_version_id: null, rev: 1, created_by: actor.userId, created_at: now, updated_at: now })
      bus.change('forms', id)
      return detail(id)
    })
  }

  s.lifecycle.every('unsent uploads', HOUR, () => cleanUploads(s))
  return {
    forms: {
      ...createFormLibrary(s),
      list: () => db.all<SummaryRow>(`${SUMMARY} ORDER BY f.updated_at DESC, f.rowid DESC`).map(toSummary),
      get: (_actor, id) => detail(id),
      create: (actor, input) => add(actor, newSchema(input?.title?.trim() || 'Untitled form')),
      saveDraft: (_actor, { formId, rev, draft }) =>
        db.tx(() => {
          const row = getForm(s, formId)
          if (row.rev !== rev) throw new ApiError('conflict', 'Someone else edited this form. Reload to see their version.')
          db.run('UPDATE forms SET draft = ?, rev = rev + 1, updated_at = ? WHERE id = ?', JSON.stringify(checkDraft(draft)), nowIso(), formId)
          bus.change('forms', formId)
          return detail(formId)
        }),
      publish: (actor, formId) =>
        db.tx(() => {
          const row = getForm(s, formId)
          const schema = JSON.stringify(checkPublishable(parseSchema(row.draft)))
          const live = findVersion(s, row.live_version_id)
          let versionId = live?.id
          // Publishing the same questions again keeps the version, so nobody who is answering has to start over.
          if (!versionId || live?.schema !== schema) {
            versionId = newId('fv')
            const { number } = db.one<{ number: number }>('SELECT coalesce(max(number), 0) + 1 AS number FROM form_versions WHERE form_id = ?', formId)!
            db.insert('form_versions', { id: versionId, form_id: formId, number, schema, created_by: actor.userId, created_at: nowIso() })
          }
          // Tidying changed the draft for everyone who has it open.
          const rev = row.draft === schema ? row.rev : row.rev + 1
          db.run("UPDATE forms SET draft = ?, rev = ?, live_version_id = ?, status = 'open', updated_at = ? WHERE id = ?", schema, rev, versionId, nowIso(), formId)
          audit.record(actor.userId, 'form.published', { kind: 'form', id: formId }, { versionId })
          bus.change('forms', formId)
          return detail(formId)
        }),
      setOpen: (actor, formId, open) =>
        db.tx(() => {
          const row = getForm(s, formId)
          if (!row.live_version_id) throw new ApiError('invalid', 'Open the form once before closing it.')
          const status = open ? 'open' : 'closed'
          if (row.status === status) return detail(formId)
          db.run('UPDATE forms SET status = ?, updated_at = ? WHERE id = ?', status, nowIso(), formId)
          audit.record(actor.userId, open ? 'form.opened' : 'form.closed', { kind: 'form', id: formId })
          bus.change('forms', formId)
          return detail(formId)
        }),
      duplicate: (actor, formId) => {
        const draft = parseSchema(getForm(s, formId).draft)
        return add(actor, { ...draft, title: `${draft.title.slice(0, MAX.formTitle - COPY.length)}${COPY}` })
      },
      submissions: (_actor, formId) => listSubmissions(s, formId),
      submission: (_actor, id) => getSubmission(s, id),
      purgeSubmission: (actor, id) => purgeSubmission(s, actor, id),
    },
    publicForms: {
      get(_rc, publicId) {
        const { formId, version } = openForm(s, publicId, 'This form is closed.')
        // Now, not after someone has answered everything.
        assertRoom(s, formId)
        const workspace = workspaceSettings(db)
        return { publicId, versionId: version.id, schema: version.schema, workspaceName: workspace.name, workspaceLogo: workspace.logo }
      },
      submit(rc, { publicId, versionId, key, answers: input, trap }) {
        // Only bots fill this in. They get the same answer as everyone else.
        if (trap) return
        db.tx(() => {
          // This one already arrived, but its sender didn't hear so. That stays true whatever happened to the form since.
          if (db.one('SELECT 1 FROM submissions s JOIN forms f ON f.id = s.form_id WHERE f.public_id = ? AND s.request_key = ?', publicId, key)) return
          s.disk.assertSpace()
          const { formId, version } = openForm(s, publicId)
          assertRoom(s, formId)
          if (version.id !== versionId) throw new ApiError('conflict', 'The questions changed while you were answering. Reload the page to see them.')
          const uploads = waitingUploads(s, formId)
          const { answers, problems } = checkAnswers(version.schema, input, (address) => uploads.take(address))
          if (Object.keys(problems).length > 0) throw invalid(problems)
          const stored = JSON.stringify(answers)
          if (stored.length > MAX_ANSWERS) throw new ApiError('invalid', 'Together, your answers are too long. About 200,000 characters fit, so shorten the longest ones.')
          const from = `${formId}:${network(rc.ip)}`
          const refusal = 'This form got too many responses from your network today. Try again tomorrow.'
          s.limiter.take(`responses:${from}`, DAILY_RESPONSES, DAY, { refusal })
          s.limiter.take(`response-bytes:${from}`, DAILY_BYTES, DAY, { refusal, amount: Buffer.byteLength(stored) })
          const id = newId('sub')
          db.insert('submissions', { id, form_id: formId, form_version_id: version.id, answers: stored, label: labelOf(version.schema, answers), created_at: nowIso(), request_key: key })
          uploads.attach(id)
          bus.change('submissions', id)
          bus.change('forms', formId)
        })
      },
    },
  }
}
