import { ApiError, type Answers, type FormSchema, type PublicForm } from '@pageflow/shared'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { WorkspaceLogo } from '@/app/Logo'
import { Button } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { Loaded, Notice, Skeleton } from '@/ui/Feedback'
import { fitAnswers, isEmpty } from './answers'
import { RespondentForm } from './RespondentForm'
import css from './respondent.module.css'

export default function PublicFormPage({ publicId }: { publicId: string }) {
  return (
    <main className={css.public}>
      <div className={css.sheet}>
        <PublicFormLoader key={publicId} publicId={publicId} />
      </div>
    </main>
  )
}

function PublicFormLoader({ publicId }: { publicId: string }) {
  // Stays as loaded while someone answers, even when the team publishes a change.
  const form = useQuery({ queryKey: ['public-form', publicId], queryFn: () => api.publicForms.get(publicId), staleTime: Infinity, gcTime: 0 })
  return (
    <Loaded query={form} loading={<Loading />} error={(error) => <Unavailable error={error} onRetry={() => void form.refetch()} />}>
      {(data) => <Answering form={data} reload={async () => (await form.refetch()).data} />}
    </Loaded>
  )
}

const storageKey = (publicId: string) => `pf-answers-${publicId}`
/** One response, from the first answer until the server has it. */
interface OpenResponse {
  /** Sent again with a retry, so a response that arrived without an answer to us isn't stored twice. */
  key: string
  /** It was sent, and may have arrived. */
  sent: boolean
  answers: Answers
}
const newResponse = (answers: Answers = {}): OpenResponse => ({ key: crypto.randomUUID(), sent: false, answers })
function readResponse(form: PublicForm): OpenResponse {
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey(form.publicId)) ?? 'null') as Partial<OpenResponse> | null
    const answers = fitAnswers(form.schema, stored?.answers)
    return typeof stored?.key === 'string' ? { key: stored.key, sent: stored.sent === true, answers } : newResponse(answers)
  } catch {
    return newResponse()
  }
}
function keepResponse(publicId: string, { answers, ...rest }: OpenResponse) {
  const store = (value: Answers) => sessionStorage.setItem(storageKey(publicId), JSON.stringify({ ...rest, answers: value }))
  try {
    store(answers)
  } catch {
    // Files can be too large to keep. The typed answers matter most.
    try {
      store(Object.fromEntries(Object.entries(answers).filter(([, v]) => !Array.isArray(v) || v.every((item) => typeof item === 'string'))))
    } catch {
      // Storage is off. The answers still live on the page.
    }
  }
}
function forgetResponse(publicId: string) {
  try {
    sessionStorage.removeItem(storageKey(publicId))
  } catch {
    // Nothing was stored.
  }
}

/** What was wrong with single answers. Text over the size limit is named by its place in the request. */
const byQuestion = (schema: FormSchema, { fields }: ApiError) =>
  Object.fromEntries(
    Object.entries(fields)
      .map(([name, message]) => [name.replace(/^answers\./, '').replace(/\..*/, ''), message] as const)
      .filter(([id]) => schema.fields.some((f) => f.id === id)),
  )

function Answering({ form, reload }: { form: PublicForm; reload: () => Promise<PublicForm | undefined> }) {
  const { publicId, schema, workspaceName, workspaceLogo } = form
  const brand = (
    <p className={css.workspace}>
      {workspaceLogo && <WorkspaceLogo src={workspaceLogo} size={32} />}
      <span>{workspaceName}</span>
    </p>
  )
  const confirm = useConfirm()
  const [response, setResponse] = useState(() => readResponse(form))
  const { answers } = response
  const [restored, setRestored] = useState(() => Object.values(answers).some((v) => !isEmpty(v)))
  const [updated, setUpdated] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const send = useAction(api.publicForms.submit, { onError: () => true })
  useDocumentTitle(`${schema.title} · ${workspaceName}`)
  useEffect(() => {
    if (!send.isSuccess) keepResponse(publicId, response)
  }, [publicId, response, send.isSuccess])

  if (send.isSuccess)
    return (
      <>
        {brand}
        <Message title="All done" focus>
          <p>{schema.thanksMessage}</p>
        </Message>
      </>
    )

  // The server ignores a key it knows. If the first try did arrive, changed answers are a response of their own.
  const change = (update: (current: Answers) => Answers) =>
    setResponse((now) => (now.sent ? newResponse(update(now.answers)) : { ...now, answers: update(now.answers) }))
  const submit = async (clean: Answers, trap: string) => {
    setFailure(null)
    setResponse((now) => ({ ...now, sent: true }))
    try {
      await send.mutateAsync({ publicId, versionId: form.versionId, key: response.key, answers: clean, trap })
      forgetResponse(publicId)
      return {}
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      // An earlier try may still have arrived.
      if (error.code !== 'network' && !response.sent) setResponse((now) => (now.key === response.key ? { ...now, sent: false } : now))
      const problems = byQuestion(schema, error)
      if (Object.keys(problems).length > 0) return problems
      const latest = error.code === 'conflict' ? await reload() : undefined
      if (latest) {
        setResponse((now) => ({ ...now, answers: fitAnswers(latest.schema, now.answers) }))
        setUpdated(true)
        setFailure('The questions changed while you were answering. Your answers are still here. Check them and send again.')
      } else setFailure(`${error.message} Your answers are still here.`)
      return {}
    }
  }
  const startOver = async () => {
    if (!(await confirm({ title: 'Clear your answers?', body: 'Everything you filled in on this form will be removed.', confirmLabel: 'Clear answers', danger: true }))) return
    setResponse(newResponse())
    setRestored(false)
  }
  return (
    <>
      {brand}
      <RespondentForm
        schema={schema}
        answers={answers}
        onAnswers={change}
        upload={(file) => api.publicForms.upload(publicId, file)}
        onSubmit={submit}
        failure={failure}
        titleAs="h1"
        notice={
          restored && !updated ? (
            <Notice
              action={
                <Button size="sm" onClick={() => void startOver()}>
                  Start over
                </Button>
              }
            >
              We kept your answers from earlier.
            </Notice>
          ) : null
        }
        footer={<p className={css.assurance}>Your answers go only to {workspaceName}.</p>}
      />
    </>
  )
}

function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = title
  }, [title])
}

function Message({ title, focus = false, children }: { title: string; focus?: boolean; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useDocumentTitle(title)
  useEffect(() => {
    if (!focus) return
    heading.current?.focus()
    window.scrollTo(0, 0)
  }, [focus])
  return (
    <div className={css.message}>
      <h1 ref={heading} tabIndex={-1}>
        {title}
      </h1>
      {children}
    </div>
  )
}

function Unavailable({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  if (error.code === 'expired')
    return (
      <Message title="This form is closed">
        <p>It no longer takes answers. If you still have something to send, contact the person who gave you the link.</p>
      </Message>
    )
  if (error.code === 'not_found')
    return (
      <Message title="We can’t find this form">
        <p>The link may be incomplete, or the form was removed. Ask the person who sent it for a new one.</p>
      </Message>
    )
  return (
    <Message title="The form didn’t load">
      <p>{error.message}</p>
      <div>
        <Button onClick={onRetry}>Try again</Button>
      </div>
    </Message>
  )
}

const Loading = () => (
  <div className={css.loading}>
    <div>
      <Skeleton width="8rem" />
    </div>
    <div>
      <Skeleton width="70%" height="2.25rem" />
      <Skeleton width="90%" />
    </div>
    {[0, 1, 2, 3].map((i) => (
      <div key={i}>
        <Skeleton width="10rem" />
        <Skeleton height={i % 2 ? '7rem' : '2.75rem'} />
      </div>
    ))}
  </div>
)
