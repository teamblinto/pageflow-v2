import { MAX, type Workspace } from '@pageflow/shared'
import { useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { keys, queryClient, useAction, useWorkspace } from '@/api/queries'
import { useUser } from '@/app/AppShell'
import { WorkspaceLogo } from '@/app/Logo'
import { cx } from '@/lib/cx'
import { plural } from '@/lib/format'
import { Loaded, Skeleton } from '@/ui/Feedback'
import { Field, Input, Select, Textarea } from '@/ui/Field'
import formCss from '../auth/form.module.css'
import { useFieldErrors } from '../auth/useFieldErrors'
import { tooLong } from '../auth/validate'
import { LogoField } from './LogoField'
import { SaveRow } from './SaveRow'
import { Section } from './Section'
import css from './settings.module.css'
import { Trash } from './Trash'
import { useUnsavedGuard } from './useUnsavedGuard'

export default function WorkspacePage() {
  const isOwner = useUser().role === 'owner'
  const workspace = useWorkspace()
  return (
    <div className={css.sections}>
      <Section title="General" text={isOwner ? undefined : 'Only the owner can change these.'}>
        <Loaded query={workspace} loading={<GeneralSkeleton />}>
          {(saved) =>
            isOwner ? (
              <>
                <LogoField logo={saved.logo} />
                <GeneralForm saved={saved} />
              </>
            ) : (
              <GeneralDetails saved={saved} />
            )
          }
        </Loaded>
      </Section>
      <Trash />
    </div>
  )
}

type General = Pick<Workspace, 'name' | 'defaultPrompt' | 'shareLinkDays'>
const LINK_DAYS = [1, 3, 7, 14, 30, 90]

function GeneralForm({ saved }: { saved: Workspace }) {
  /** Only what was edited, so untouched fields follow the saved values. */
  const [edits, setEdits] = useState<Partial<General>>({})
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const name = edits.name ?? saved.name
  const defaultPrompt = edits.defaultPrompt ?? saved.defaultPrompt
  const shareLinkDays = edits.shareLinkDays ?? saved.shareLinkDays
  const dirty = name.trim() !== saved.name || defaultPrompt.trim() !== saved.defaultPrompt || shareLinkDays !== saved.shareLinkDays
  useUnsavedGuard(dirty)

  const save = useAction(({ patch }: { patch: General; from: Partial<General> }) => api.workspace.update(patch), {
    onSuccess: (result, { from }) => {
      queryClient.setQueryData(keys.workspace, result)
      // Keep anything typed while saving.
      setEdits((now) => (now === from ? {} : now))
    },
    onError: fromServer,
  })
  const edit = (patch: Partial<General>) => {
    setEdits((now) => ({ ...now, ...patch }))
    Object.keys(patch).forEach(clear)
  }
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!dirty || show({ name: name.trim() ? null : 'Enter a workspace name.', defaultPrompt: defaultPrompt.trim() ? tooLong(defaultPrompt, MAX.defaultPrompt) : 'Enter a default prompt.' })) return
    save.mutate({ patch: { name: name.trim(), defaultPrompt: defaultPrompt.trim(), shareLinkDays }, from: edits })
  }
  return (
    <form ref={form} noValidate onSubmit={submit} className={cx(css.form, css.wideForm)}>
      <Field label="Workspace name" error={errors.name} required className={cx(formCss.field, css.short)}>
        {(control) => <Input {...control} name="name" autoComplete="organization" maxLength={MAX.workspaceName} value={name} onChange={(e) => edit({ name: e.target.value })} />}
      </Field>
      <Field label="Default prompt" hint="New projects start with this. It can be changed for each project." error={tooLong(defaultPrompt, MAX.defaultPrompt) ?? errors.defaultPrompt} required className={formCss.field}>
        {(control) => <Textarea {...control} name="defaultPrompt" autoComplete="off" value={defaultPrompt} onChange={(e) => edit({ defaultPrompt: e.target.value })} />}
      </Field>
      <Field label="Share links last" hint="For new links to private pages. Links you already sent don’t change." className={cx(formCss.field, css.short)}>
        {(control) => (
          <Select {...control} name="shareLinkDays" value={shareLinkDays} onChange={(e) => edit({ shareLinkDays: Number(e.target.value) })}>
            {[...new Set([...LINK_DAYS, saved.shareLinkDays])]
              .sort((a, b) => a - b)
              .map((days) => (
                <option key={days} value={days}>
                  {plural(days, 'day')}
                </option>
              ))}
          </Select>
        )}
      </Field>
      <SaveRow dirty={dirty} saving={save.isPending} saved={save.isSuccess} />
    </form>
  )
}

const GeneralDetails = ({ saved }: { saved: Workspace }) => (
  <dl className={css.details}>
    {saved.logo && (
      <div>
        <dt>Logo</dt>
        <dd>
          <WorkspaceLogo src={saved.logo} size={40} />
        </dd>
      </div>
    )}
    <div>
      <dt>Workspace name</dt>
      <dd>{saved.name}</dd>
    </div>
    <div>
      <dt>Default prompt</dt>
      <dd>{saved.defaultPrompt}</dd>
    </div>
    <div>
      <dt>Share links last</dt>
      <dd>{plural(saved.shareLinkDays, 'day')}</dd>
    </div>
  </dl>
)

const GeneralSkeleton = () => (
  <div className={css.details}>
    <Skeleton width="14rem" height="4rem" />
    <Skeleton width="14rem" height="2.75rem" />
    <Skeleton height="5rem" />
    <Skeleton width="14rem" height="2.75rem" />
  </div>
)
