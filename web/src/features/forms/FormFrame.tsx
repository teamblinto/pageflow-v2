import type { FormDetail, FormStatus } from '@pageflow/shared'
import type { ReactNode } from 'react'
import { Page, TabNav } from '@/app/Page'
import { Skeleton, Status } from '@/ui/Feedback'
import css from './editor.module.css'

export const FormStatusLabel = ({ status }: { status: FormStatus }) =>
  status === 'open' ? <Status tone="success">Open</Status> : <Status>{status === 'draft' ? 'Draft' : 'Closed'}</Status>

const BACK = { link: { to: '/forms' }, label: 'Forms' } as const

interface FormFrameProps {
  form: FormDetail
  title?: string
  heading?: ReactNode
  /** Beside the status. */
  meta?: ReactNode
  actions?: ReactNode
  children: ReactNode
}
/** Header and tabs shared by a form’s questions and responses. */
export function FormFrame({ form, title = form.title, heading, meta, actions, children }: FormFrameProps) {
  const params = { formId: form.id }
  return (
    <Page
      title={title || 'Untitled form'}
      heading={heading}
      back={BACK}
      width="narrow"
      actions={actions}
      description={
        <span className={css.meta}>
          <FormStatusLabel status={form.status} />
          {meta}
        </span>
      }
      tabs={
        <TabNav
          label="Form"
          items={[
            { label: 'Questions', link: { to: '/forms/$formId', params } },
            { label: form.responseCount > 0 ? `Responses (${form.responseCount.toLocaleString('en')})` : 'Responses', link: { to: '/forms/$formId/responses', params } },
          ]}
        />
      }
    >
      {children}
    </Page>
  )
}

export const FormFrameLoading = ({ children }: { children: ReactNode }) => (
  <Page title="Form" back={BACK} width="narrow" heading={<><h1 className="sr-only">Form</h1><Skeleton width="16rem" height="2rem" /></>}>
    {children}
  </Page>
)
export const FormFrameError = ({ children }: { children: ReactNode }) => (
  <Page title="Form" back={BACK} width="narrow" heading={<h1 className="sr-only">Form</h1>}>
    {children}
  </Page>
)
