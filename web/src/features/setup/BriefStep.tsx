import { MAX, type FormSummary, type SubmissionSummary } from '@pageflow/shared'
import { useId } from 'react'
import { useForms, useSubmissions } from '@/api/queries'
import { plural } from '@/lib/format'
import { LinkButton } from '@/ui/Button'
import { Loaded, Notice, Skeleton, Time } from '@/ui/Feedback'
import { Field, Select, Textarea } from '@/ui/Field'
import { tooLong } from '../auth/validate'
import css from './setup.module.css'
import { useReplaceAnswers } from './useReplaceAnswers'
import type { SetupDraft } from './useSetupDraft'

export function BriefStep({ draft, error }: { draft: SetupDraft; error: string | null }) {
  const forms = useForms()
  return (
    <div className={css.columns}>
      <div className={css.main}>
        <Field label="What should the page do?" error={tooLong(draft.prompt, MAX.prompt) ?? error}>
          {(p) => <Textarea {...p} rows={3} value={draft.prompt} onChange={(e) => draft.change({ prompt: e.target.value })} />}
        </Field>
        <section className={css.section} aria-labelledby="response-title">
          <h2 id="response-title">Client response</h2>
          <Loaded query={forms} loading={<ListSkeleton />}>
            {(list) => <Responses forms={list} draft={draft} />}
          </Loaded>
        </section>
      </div>
      <AnswerPreview draft={draft} />
    </div>
  )
}

function Responses({ forms, draft }: { forms: FormSummary[]; draft: SetupDraft }) {
  const answered = forms.filter((f) => f.responseCount > 0)
  // Start where the newest answers are.
  const newest = answered.toSorted((a, b) => (b.lastResponseAt ?? '').localeCompare(a.lastResponseAt ?? ''))[0]
  const form = answered.find((f) => f.id === draft.formId) ?? newest
  const submissions = useSubmissions(form?.id ?? null)
  const mayReplace = useReplaceAnswers(draft)
  const choose = async (patch: { formId: string } | { submissionId: string | null }) => {
    // Without a response, another form leaves the details alone.
    const keeps = 'formId' in patch && draft.submissionId === null
    // Earlier edits belong to the response they were made in.
    if ((keeps || (await mayReplace())) && (await draft.save())) void draft.save(patch)
  }
  if (!form)
    return (
      <Notice action={<LinkButton to="/forms" size="sm">{forms.length ? 'Open forms' : 'Create a form'}</LinkButton>}>
        {forms.length ? 'No client has answered a form yet. Share a form’s link, or continue with your description only.' : 'Forms collect what the page should say. You can also continue with your description only.'}
      </Notice>
    )
  return (
    <>
      {answered.length > 1 && (
        <Field label="Form">
          {(p) => (
            <Select {...p} value={form.id} onChange={(e) => void choose({ formId: e.target.value })}>
              {answered.map((f) => <option key={f.id} value={f.id}>{f.title} ({plural(f.responseCount, 'response')})</option>)}
            </Select>
          )}
        </Field>
      )}
      <Loaded query={submissions} loading={<ListSkeleton />}>
        {(list) => <ResponseList submissions={list} chosen={draft.submissionId} onChoose={(submissionId) => void choose({ submissionId })} />}
      </Loaded>
    </>
  )
}

function ResponseList({ submissions, chosen, onChoose }: { submissions: SubmissionSummary[]; chosen: string | null; onChoose: (submissionId: string | null) => void }) {
  const name = useId()
  return (
    <fieldset className={css.responses}>
      <legend className="sr-only">Response</legend>
      {submissions.map((s) => (
        <label key={s.id}>
          <input type="radio" name={name} checked={chosen === s.id} onChange={() => onChoose(s.id)} />
          <span className={css.responseName}>{s.label}</span>
          <span className={css.responseMeta}>
            {s.usedByProjectIds.length > 0 && <>Used in {plural(s.usedByProjectIds.length, 'project')}, </>}
            <Time iso={s.createdAt} />
          </span>
        </label>
      ))}
      <label>
        <input type="radio" name={name} checked={chosen === null} onChange={() => onChoose(null)} />
        <span className={css.responseName}>No response</span>
        <span className={css.responseMeta}>Description only</span>
      </label>
    </fieldset>
  )
}

function AnswerPreview({ draft }: { draft: SetupDraft }) {
  return (
    <aside className={css.preview} aria-label="Answers" aria-busy={draft.copying}>
      {draft.copying ? (
        <div className={css.answers}>{[0, 1, 2, 3].map((i) => <div key={i}><Skeleton width="35%" height="0.75rem" /><Skeleton width={`${90 - i * 12}%`} /></div>)}</div>
      ) : draft.answers.length === 0 ? (
        <p className={css.previewEmpty}>Choose a response to read the answers here. Without one, the page keeps sample text wherever your description doesn’t say what to write.</p>
      ) : (
        // Focusable so it can be scrolled from the keyboard.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        <dl className={css.answers} tabIndex={0}>
          {draft.answers.map((a) => (
            <div key={a.id}>
              <dt>{a.label || 'Extra detail'}</dt>
              <dd>{a.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </aside>
  )
}

const ListSkeleton = () => <div className={css.listSkeleton}>{[0, 1, 2, 3].map((i) => <Skeleton key={i} height="1.25rem" width={`${95 - i * 8}%`} />)}</div>
