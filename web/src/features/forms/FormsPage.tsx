import type { FormSummary } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { CopyPlus, Ellipsis, Link2, Lock, LockOpen, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/api'
import { keys, useAction, useForms } from '@/api/queries'
import { Page } from '@/app/Page'
import { plural } from '@/lib/format'
import { Button, IconButton } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { EmptyState, Loaded, Skeleton, Time } from '@/ui/Feedback'
import { Menu, type MenuItem } from '@/ui/Popover'
import { useToast } from '@/ui/Toast'
import { FilterInput } from './FilterInput'
import { FormStatusLabel } from './FormFrame'
import { formUrl } from './formLink'
import css from './lists.module.css'

/** Fewer fit on one screen, so a filter would only be in the way. */
const FILTER_FROM = 8

export default function FormsPage() {
  const forms = useForms()
  const navigate = useNavigate()
  const client = useQueryClient()
  const create = useAction(() => api.forms.create(), {
    onSuccess: (form) => {
      // Opens without a loading step, ready for typing the title.
      client.setQueryData(keys.form(form.id), form)
      void navigate({ to: '/forms/$formId', params: { formId: form.id } })
    },
  })
  const newForm = (
    <Button variant="primary" icon={<Plus size={16} aria-hidden />} loading={create.isPending} onClick={() => create.mutate()}>
      New form
    </Button>
  )
  return (
    <Page title="Forms" actions={forms.data?.length === 0 ? undefined : newForm}>
      <Loaded query={forms} loading={<Loading />}>
        {(data) =>
          data.length === 0 ? (
            <EmptyState title="No forms yet" action={newForm}>
              Ask clients the questions you need to build their page. Their answers arrive here.
            </EmptyState>
          ) : (
            <FormList forms={data} />
          )
        }
      </Loaded>
    </Page>
  )
}

function FormList({ forms }: { forms: FormSummary[] }) {
  const [text, setText] = useState('')
  const shown = forms.filter((f) => f.title.toLowerCase().includes(text.trim().toLowerCase()))
  return (
    <div className={css.list}>
      {(forms.length >= FILTER_FROM || text) && <FilterInput label="Search forms" value={text} onChange={setText} count={shown.length} />}
      {shown.length === 0 ? (
        <p className={css.none}>No form matches “{text.trim()}”.</p>
      ) : (
        <table className={css.table}>
          <thead>
            <tr>
              <th scope="col">Title</th>
              <th scope="col">Status</th>
              <th scope="col" className={css.number}>Responses</th>
              <th scope="col">Last response</th>
              <th scope="col">Updated</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((form) => (
              <FormRow key={form.id} form={form} />
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function FormRow({ form }: { form: FormSummary }) {
  const name = form.title || 'Untitled form'
  return (
    <tr>
      <th scope="row" className={css.name}>
        <Link to="/forms/$formId" params={{ formId: form.id }} className={css.rowLink}>
          {name}
        </Link>
      </th>
      <td>
        <FormStatusLabel status={form.status} />
      </td>
      <td className={css.number}>
        <span className={css.wideOnly}>{form.responseCount.toLocaleString('en')}</span>
        <span className={css.narrowOnly}>{plural(form.responseCount, 'response')}</span>
      </td>
      <td className={css.wideCell} data-none={form.lastResponseAt === null || undefined}>
        {form.lastResponseAt ? (
          <>
            <span className={css.narrowOnly}>Last </span>
            <Time iso={form.lastResponseAt} />
          </>
        ) : (
          'None yet'
        )}
      </td>
      <td>
        <span className={css.narrowOnly}>Updated </span>
        <Time iso={form.updatedAt} />
      </td>
      <td className={css.actions}>
        <FormMenu form={form} name={name} />
      </td>
    </tr>
  )
}

function FormMenu({ form, name }: { form: FormSummary; name: string }) {
  const toast = useToast()
  const confirm = useConfirm()
  const navigate = useNavigate()
  const setOpen = useAction((open: boolean) => api.forms.setOpen(form.id, open), {
    onSuccess: (_, open) => toast({ message: open ? `“${name}” is open` : `“${name}” is closed`, action: { label: 'Undo', onClick: () => setOpen.mutate(!open) } }),
  })
  const duplicate = useAction(() => api.forms.duplicate(form.id), {
    onSuccess: (copy) => toast({ message: 'Form duplicated', action: { label: 'Open copy', onClick: () => void navigate({ to: '/forms/$formId', params: { formId: copy.id } }) } }),
  })
  const restore = useAction(() => api.trash.restore('form', form.id), { success: `“${name}” is back` })
  const remove = useAction(() => api.forms.remove(form.id), {
    onSuccess: () => {
      // The row that had focus is gone.
      document.getElementById('main')?.focus()
      toast({ message: `“${name}” moved to trash`, action: { label: 'Undo', onClick: () => restore.mutate() } })
    },
  })
  const copy = () =>
    void navigator.clipboard.writeText(formUrl(form.publicId)).then(
      () => toast({ message: 'Link copied' }),
      () => toast({ message: 'The browser didn’t allow copying. Open the form to copy its link.', tone: 'error' }),
    )
  const askDelete = async () => {
    const ok = await confirm({
      title: `Delete “${name}”?`,
      body: `${form.status === 'open' ? 'Its link stops working at once. ' : ''}The form${form.responseCount ? ` and its ${plural(form.responseCount, 'response')}` : ''} can be restored for 30 days.`,
      confirmLabel: 'Delete form',
      danger: true,
    })
    if (ok) remove.mutate()
  }
  const items: MenuItem[] = [
    ...(form.status === 'open' ? [{ label: 'Copy link', icon: <Link2 size={16} aria-hidden />, onSelect: copy }] : []),
    { label: 'Duplicate', icon: <CopyPlus size={16} aria-hidden />, onSelect: () => duplicate.mutate() },
    ...(form.status === 'open' ? [{ label: 'Close form', icon: <Lock size={16} aria-hidden />, onSelect: () => setOpen.mutate(false) }] : []),
    ...(form.status === 'closed' ? [{ label: 'Reopen form', icon: <LockOpen size={16} aria-hidden />, onSelect: () => setOpen.mutate(true) }] : []),
    'separator',
    { label: 'Delete', icon: <Trash2 size={16} aria-hidden />, danger: true, onSelect: () => void askDelete() },
  ]
  return (
    <Menu
      label={`Actions for ${name}`}
      items={items}
      trigger={(props) => (
        <IconButton {...props} label={`Actions for ${name}`}>
          <Ellipsis size={18} aria-hidden />
        </IconButton>
      )}
    />
  )
}

const Loading = () => (
  <div className={css.loading}>
    {[14, 11, 13, 16].map((width) => (
      <div key={width}>
        <Skeleton width={`${width}rem`} />
        <Skeleton width="5rem" />
      </div>
    ))}
  </div>
)
