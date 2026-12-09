import { ApiError, type Answers, type PublicForm } from '@pageflow/shared'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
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
function readAnswers(form: PublicForm): Answers {
  try {
    return fitAnswers(form.schema, JSON.parse(sessionStorage.getItem(storageKey(form.publicId)) ?? 'null'))
  } catch {
    return {}
  }
}
function keepAnswers(publicId: string, answers: Answers) {
  const store = (value: Answers) => sessionStorage.setItem(storageKey(publicId), JSON.stringify(value))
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
function forgetAnswers(publicId: string) {
  try {
    sessionStorage.removeItem(storageKey(publicId))
  } catch {
    // Nothing was stored.
  }
}

function Answering({ form, reload }: { form: PublicForm; reload: () => Promise<PublicForm | undefined> }) {
  const { publicId, schema, workspaceName } = form
  const confirm = useConfirm()
  const [answers, setAnswers] = useState(() => readAnswers(form))
  const [restored, setRestored] = useState(() => Object.values(answers).some((v) => !isEmpty(v)))
  const [updated, setUpdated] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const send = useAction(api.publicForms.submit, { onError: () => true })
  useDocumentTitle(`${schema.title} · ${workspaceName}`)
  useEffect(() => {
    if (!send.isSuccess) keepAnswers(publicId, answers)
  }, [publicId, answers, send.isSuccess])

  if (send.isSuccess)
    return (
      <>
        <p className={css.workspace}>{workspaceName}</p>
        <Message title="All done" focus>
          <p>{schema.thanksMessage}</p>
        </Message>
      </>
    )

  const submit = async (clean: Answers, trap: string) => {
    setFailure(null)
    try {
      await send.mutateAsync({ publicId, versionId: form.versionId, answers: clean, trap })
      forgetAnswers(publicId)
      return {}
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      if (error.code === 'invalid' && Object.keys(error.fields).length > 0) return error.fields
      const latest = error.code === 'conflict' ? await reload() : undefined
      if (latest) {
        setAnswers((current) => fitAnswers(latest.schema, current))
        setUpdated(true)
        setFailure('The questions changed while you were answering. Your answers are still here. Check them and send again.')
      } else setFailure(`${error.message} Your answers are still here.`)
      return {}
    }
  }
  const startOver = async () => {
    if (!(await confirm({ title: 'Clear your answers?', body: 'Everything you filled in on this form will be removed.', confirmLabel: 'Clear answers', danger: true }))) return
    setAnswers({})
    setRestored(false)
  }
  return (
    <>
      <p className={css.workspace}>{workspaceName}</p>
      <RespondentForm
        schema={schema}
        answers={answers}
        onAnswers={setAnswers}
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
