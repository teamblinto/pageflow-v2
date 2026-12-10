import type { Answers, FormSchema } from '@pageflow/shared'
import { useCallback, useRef, useState, type SubmitEvent, type KeyboardEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { plural } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Notice } from '@/ui/Feedback'
import { answerProblems, cleanAnswers } from './answers'
import type { Waiting } from './FileInput'
import { QuestionInput, type AnswerChange, type Upload } from './QuestionInput'
import css from './respondent.module.css'

interface RespondentFormProps {
  schema: FormSchema
  answers: Answers
  onAnswers: (change: (current: Answers) => Answers) => void
  upload: Upload
  /** Resolves to problems the server found, by question. */
  onSubmit: (answers: Answers, trap: string) => Promise<Record<string, string>>
  /** Shown next to the button: why the last attempt failed. */
  failure: string | null
  /** `h1` on its own page, `h2` inside a dialog. */
  titleAs: 'h1' | 'h2'
  notice?: ReactNode
  footer?: ReactNode
}

/** Bots fill in every field. The name means nothing, so browsers never autofill it for a person. */
const TRAP = 'pf-q0'
const anchor = (id: string) => `question-${id}`
function focusQuestion(id: string) {
  const box = document.getElementById(anchor(id))
  box?.querySelector<HTMLElement>('input, textarea, select')?.focus({ preventScroll: true })
  void box?.scrollIntoView({ block: 'center' })
}

export function RespondentForm({ schema, answers, onAnswers, upload, onSubmit, failure, titleAs: Title, notice, footer }: RespondentFormProps) {
  const [attempted, setAttempted] = useState(false)
  /** Problems only the server or the browser can see. Cleared when the answer changes. */
  const [reported, setReported] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)
  const [files, setFiles] = useState<Record<string, Waiting>>({})
  /** Send was pressed during an upload. */
  const [early, setEarly] = useState(false)
  const busy = useRef(false)
  const summary = useRef<HTMLDivElement>(null)

  // Questions can change while someone answers them, so only those that are there count.
  const waiting = schema.fields.flatMap((f) => (f.type === 'file' && files[f.id] ? [[f.id, files[f.id] as Waiting] as const] : []))
  const uploading = waiting.some(([, w]) => w.uploading)
  const refused = Object.fromEntries(waiting.flatMap(([id, w]) => (w.problem ? [[id, w.problem]] : [])))
  const problems: Record<string, string> = attempted ? { ...answerProblems(schema, answers), ...reported, ...refused } : reported
  const wrong = schema.fields.filter((f) => problems[f.id])
  const sectionAs = Title === 'h1' ? 'h2' : 'h3'

  const onWaiting = useCallback((id: string, now: Waiting) => {
    setEarly(false)
    setFiles((all) => ({ ...all, [id]: now }))
  }, [])
  const change = (id: string, next: AnswerChange) => {
    setReported(({ [id]: _, ...rest }) => rest)
    onAnswers((all) => ({ ...all, [id]: typeof next === 'function' ? next(all[id] ?? null) : next }))
  }
  const showProblems = (extra: Record<string, string>) => {
    flushSync(() => {
      setAttempted(true)
      setReported(extra)
    })
    summary.current?.focus({ preventScroll: true })
    void summary.current?.scrollIntoView({ block: 'center' })
  }
  const submit = async (form: HTMLFormElement) => {
    if (busy.current) return
    if (uploading) return setEarly(true)
    const clean = cleanAnswers(schema, answers)
    // A half-typed date reads as empty, so only the browser knows about it.
    const halfDates = Object.fromEntries(
      schema.fields
        .filter((f) => f.type === 'date' && document.getElementById(anchor(f.id))?.querySelector('input')?.validity.badInput)
        .map((f) => [f.id, 'Enter a full date.']),
    )
    if (Object.keys({ ...answerProblems(schema, clean), ...halfDates, ...refused }).length > 0) return showProblems(halfDates)
    busy.current = true
    setSending(true)
    const trap = new FormData(form).get(TRAP)
    const rejected = await onSubmit(clean, typeof trap === 'string' ? trap : '')
    busy.current = false
    setSending(false)
    if (Object.keys(rejected).length > 0) showProblems(rejected)
  }
  const onFormSubmit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault()
    void submit(e.currentTarget)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    // Enter in a text box must not send a long form early.
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && schema.fields.length > 1) e.preventDefault()
  }

  const notSent = early && uploading ? 'A file is still uploading. Send your answers when it’s done.' : failure
  return (
    // The listener only stops Enter from submitting; the fields stay native.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <form noValidate aria-label={schema.title} className={css.form} onSubmit={onFormSubmit} onKeyDown={onKeyDown}>
      <header className={css.head}>
        <Title>{schema.title}</Title>
        {schema.description && <p>{schema.description}</p>}
      </header>
      {notice}
      {wrong.length > 0 && (
        <div ref={summary} tabIndex={-1} className={css.summary} role="group" aria-label="Problems with your answers">
          <p>{plural(wrong.length, 'answer needs', 'answers need')} another look</p>
          <ul>
            {wrong.map((field) => (
              <li key={field.id}>
                <a
                  href={`#${anchor(field.id)}`}
                  onClick={(e) => {
                    e.preventDefault()
                    focusQuestion(field.id)
                  }}
                >
                  {field.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {schema.fields.map((field) => (
        <div key={field.id} id={anchor(field.id)}>
          <QuestionInput
            field={field}
            value={answers[field.id] ?? null}
            onChange={(next) => change(field.id, next)}
            error={problems[field.id]}
            upload={upload}
            onWaiting={onWaiting}
            sectionAs={sectionAs}
          />
        </div>
      ))}
      <div className={css.trap} aria-hidden>
        <label>
          Leave this empty
          <input name={TRAP} tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <footer className={css.foot}>
        {notSent && !sending && <Notice tone="danger">{notSent}</Notice>}
        <Button type="submit" variant="primary" size="lg" loading={sending} className={css.submit}>
          {schema.submitLabel || 'Send'}
        </Button>
        {footer}
      </footer>
    </form>
  )
}
