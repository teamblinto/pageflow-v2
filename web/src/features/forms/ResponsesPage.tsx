import type { FormDetail, SubmissionSummary } from '@pageflow/shared'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { useForm, useProjects, useSubmissions } from '@/api/queries'
import { plural } from '@/lib/format'
import { Button, LinkButton } from '@/ui/Button'
import { CopyButton, EmptyState, ErrorState, Loaded, Skeleton, Time } from '@/ui/Feedback'
import { FilterInput } from './FilterInput'
import { FormFrame, FormFrameError, FormFrameLoading } from './FormFrame'
import { formUrl } from './formLink'
import css from './lists.module.css'

const PAGE = 50
const FILTER_FROM = 12

export default function ResponsesPage({ formId }: { formId: string }) {
  const form = useForm(formId)
  const submissions = useSubmissions(formId)
  return (
    <Loaded
      query={form}
      loading={
        <FormFrameLoading>
          <Loading />
        </FormFrameLoading>
      }
      error={(error) => (
        <FormFrameError>
          <ErrorState error={error} onRetry={() => void form.refetch()} />
        </FormFrameError>
      )}
    >
      {(data) => (
        <FormFrame form={data} actions={data.status === 'open' && data.responseCount > 0 && <CopyButton value={formUrl(data.publicId)} size="md" />}>
          <h2 className="sr-only">Responses</h2>
          <Loaded query={submissions} loading={<Loading />}>
            {(list) => (list.length === 0 ? <NoResponses form={data} /> : <ResponseList responses={list} />)}
          </Loaded>
        </FormFrame>
      )}
    </Loaded>
  )
}

function NoResponses({ form }: { form: FormDetail }) {
  const editor = (label: string) => (
    <LinkButton to="/forms/$formId" params={{ formId: form.id }} variant="primary">
      {label}
    </LinkButton>
  )
  if (form.status === 'draft')
    return (
      <EmptyState title="Publish the form first" action={editor('Go to questions')}>
        Clients can answer once the form is open. Their answers then arrive here.
      </EmptyState>
    )
  if (form.status === 'closed')
    return (
      <EmptyState title="No responses" action={editor('Go to questions')}>
        This form closed before anyone answered. Reopen it to accept responses.
      </EmptyState>
    )
  return (
    <EmptyState title="No responses yet" action={<CopyButton value={formUrl(form.publicId)} variant="primary" size="md" />}>
      Send the link to your client. Their answers arrive here as soon as they send them.
    </EmptyState>
  )
}

function ResponseList({ responses }: { responses: SubmissionSummary[] }) {
  const projects = useProjects().data
  const [text, setText] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const wanted = text.trim().toLowerCase()
  const matching = responses.filter((r) => r.label.toLowerCase().includes(wanted))
  const shown = matching.slice(0, limit)

  const usedIn = (ids: string[]) => {
    if (ids.length === 0) return 'Not used yet'
    const first = projects?.find((p) => p.id === ids[0])?.name
    return ids.length === 1 && first ? `Used in ${first}` : `Used in ${plural(ids.length, 'project')}`
  }
  const showMore = (list: HTMLElement | null) => {
    setLimit(limit + PAGE)
    // Continue reading at the first new row.
    requestAnimationFrame(() => list?.querySelectorAll('a')[limit]?.focus())
  }
  return (
    <div className={css.list}>
      {(responses.length >= FILTER_FROM || text) && (
        <FilterInput
          label="Search responses"
          value={text}
          count={matching.length}
          onChange={(value) => {
            setText(value)
            setLimit(PAGE)
          }}
        />
      )}
      {shown.length === 0 && <p className={css.none}>No response matches “{text.trim()}”.</p>}
      <ul className={css.rows}>
        {shown.map((r) => (
          <li key={r.id}>
            <Link to="/responses/$submissionId" params={{ submissionId: r.id }} className={css.rowLink}>
              {r.label}
            </Link>
            <span className={css.used}>{usedIn(r.usedByProjectIds)}</span>
            <span className={css.when}>
              <Time iso={r.createdAt} />
            </span>
          </li>
        ))}
      </ul>
      {matching.length > shown.length && (
        <div className={css.more}>
          <span>
            Showing {shown.length} of {matching.length.toLocaleString('en')}
          </span>
          <Button onClick={(e) => showMore(e.currentTarget.closest('div')?.previousElementSibling as HTMLElement | null)}>Show more</Button>
        </div>
      )}
    </div>
  )
}

const Loading = () => (
  <div className={css.loading}>
    {[9, 12, 8, 11, 10].map((width) => (
      <div key={width}>
        <Skeleton width={`${width}rem`} />
        <Skeleton width="5rem" />
      </div>
    ))}
  </div>
)
