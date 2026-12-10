import { ApiError, MAX, type FormDetail } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { api } from '@/api'
import { keys, storeSaved, useAction, useForm } from '@/api/queries'
import { Button } from '@/ui/Button'
import { ErrorState, Loaded, Skeleton } from '@/ui/Feedback'
import { Field, Input, Textarea } from '@/ui/Field'
import { useToast } from '@/ui/Toast'
import { tooLong } from '../auth/validate'
import css from './editor.module.css'
import { FormFrame, FormFrameError, FormFrameLoading } from './FormFrame'
import { PreviewDialog } from './PreviewDialog'
import { questionItem, QuestionList } from './QuestionList'
import { SaveProblem, SaveState } from './SaveState'
import { findProblems, sameSchema, tidySchema } from './schema'
import { PublishedDialog, ShareBar } from './ShareForm'
import { useDraft } from './useDraft'

export default function FormEditorPage({ formId }: { formId: string }) {
  const form = useForm(formId)
  return (
    <Loaded
      query={form}
      loading={
        <FormFrameLoading>
          <div className={css.loading}>
            {[0, 1, 2, 3].map((i) => (
              <div key={i}>
                <Skeleton width="10rem" />
                <Skeleton height={i % 2 ? '6rem' : '2.25rem'} />
              </div>
            ))}
          </div>
        </FormFrameLoading>
      }
      error={(error) => (
        <FormFrameError>
          <ErrorState error={error} onRetry={() => void form.refetch()} />
        </FormFrameError>
      )}
    >
      {(data) => <Editor form={data} />}
    </Loaded>
  )
}

const NEW_TITLE = 'Untitled form'

function Editor({ form }: { form: FormDetail }) {
  const client = useQueryClient()
  const toast = useToast()
  const { store, settle, draft, status, error } = useDraft(form)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [checked, setChecked] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [justOpened, setJustOpened] = useState(false)
  const [isNew] = useState(() => form.rev === 1 && form.title === NEW_TITLE)
  const problemBox = useRef<HTMLDivElement>(null)
  const previewButton = useRef<HTMLButtonElement>(null)
  const title = useRef<HTMLTextAreaElement>(null)

  const introProblem = tooLong(draft.description, MAX.formDescription)
  const problems = checked ? findProblems(draft) : []
  const changed = form.live === null || !sameSchema(form.live.schema, draft)
  const publish = useAction(
    async () => {
      store.edit(tidySchema)
      if (!(await store.flush())) throw new ApiError('conflict', 'Your latest changes aren’t saved, so the form wasn’t published.')
      return api.forms.publish(form.id)
    },
    {
      onSuccess: (saved) => {
        storeSaved(client, keys.form(form.id), saved)
        setChecked(false)
        // The publish button is about to disappear.
        previewButton.current?.focus({ preventScroll: true })
        if (form.status === 'open') toast({ message: 'Changes published' })
        else setJustOpened(true)
      },
    },
  )
  const tryPublish = () => {
    if (findProblems(draft).length === 0) return publish.mutate()
    flushSync(() => setChecked(true))
    problemBox.current?.focus()
  }
  const goTo = (fieldId: string | null) => {
    if (fieldId === null) return title.current?.focus()
    flushSync(() => setActiveId(fieldId))
    const item = questionItem(fieldId)
    item?.querySelector<HTMLElement>('[aria-invalid]')?.focus({ preventScroll: true })
    void item?.scrollIntoView({ block: 'center' })
  }

  return (
    <FormFrame
      form={form}
      title={draft.title}
      heading={
        <h1>
          <textarea
            ref={title}
            aria-label="Form title"
            rows={1}
            placeholder={NEW_TITLE}
            maxLength={MAX.formTitle}
            className={css.title}
            // A new form starts with its name.
            // eslint-disable-next-line jsx-a11y/no-autofocus
            autoFocus={isNew}
            onFocus={(e) => e.target.value === NEW_TITLE && e.target.select()}
            value={draft.title}
            onChange={(e) => store.edit((d) => ({ ...d, title: e.target.value.replace(/\s*\n\s*/g, ' ') }))}
            onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
          />
        </h1>
      }
      meta={<SaveState status={status} onRetry={() => void store.flush()} />}
      actions={
        <>
          <Button ref={previewButton} onClick={() => setPreviewing(true)}>Preview</Button>
          {changed && (
            <Button variant="primary" loading={publish.isPending} onClick={tryPublish}>
              {form.status === 'draft' ? 'Publish' : form.status === 'open' ? 'Publish changes' : 'Publish and reopen'}
            </Button>
          )}
        </>
      }
    >
      <div className={css.editor}>
        <SaveProblem formId={form.id} store={store} status={status} error={error} />
        {problems.length > 0 && (
          <div ref={problemBox} tabIndex={-1} role="group" aria-label="Before you publish" className={css.problems}>
            <p>Before you publish</p>
            <ul>
              {problems.map(({ fieldId, message }, i) => {
                const index = draft.fields.findIndex((f) => f.id === fieldId)
                const name = draft.fields[index]?.label.trim() || `Item ${index + 1}`
                const text = fieldId === null ? message : `${name}: ${message.charAt(0).toLowerCase()}${message.slice(1)}`
                return (
                  <li key={i}>
                    {fieldId === null && draft.title.trim() ? (
                      text
                    ) : (
                      <button type="button" onClick={() => goTo(fieldId)}>
                        {text}
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )}
        {form.status !== 'draft' && <ShareBar form={form} />}
        <section aria-labelledby="questions-title">
          <h2 id="questions-title" className="sr-only">
            Questions
          </h2>
          <textarea
            aria-label="Introduction"
            aria-invalid={introProblem ? true : undefined}
            aria-describedby={introProblem ? 'intro-problem' : undefined}
            rows={1}
            placeholder="Add a short introduction"
            className={css.description}
            value={draft.description}
            onChange={(e) => store.edit((d) => ({ ...d, description: e.target.value }))}
          />
          {introProblem && (
            <p id="intro-problem" className={css.problem} role="alert">
              {introProblem}
            </p>
          )}
          <QuestionList schema={draft} store={store} settle={settle} problems={problems} activeId={activeId} onActivate={setActiveId} />
        </section>
        <section aria-labelledby="ending-title" className={css.ending}>
          <h2 id="ending-title">Sending</h2>
          <Field label="Button text">
            {(control) => <Input {...control} className={css.buttonText} placeholder="Send" maxLength={MAX.submitLabel} value={draft.submitLabel} onChange={(e) => store.edit((d) => ({ ...d, submitLabel: e.target.value }))} />}
          </Field>
          <Field label="Thank-you message" hint="Shown after a client sends their answers." error={tooLong(draft.thanksMessage, MAX.thanksMessage)}>
            {(control) => <Textarea {...control} rows={2} value={draft.thanksMessage} onChange={(e) => store.edit((d) => ({ ...d, thanksMessage: e.target.value }))} />}
          </Field>
        </section>
      </div>
      <PreviewDialog schema={draft} open={previewing} onClose={() => setPreviewing(false)} />
      <PublishedDialog publicId={form.publicId} open={justOpened} onClose={() => setJustOpened(false)} />
    </FormFrame>
  )
}
