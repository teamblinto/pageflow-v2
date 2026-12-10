import { MAX } from '@pageflow/shared'
import { useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { keys, queryClient, useAction } from '@/api/queries'
import { useUser } from '@/app/AppShell'
import { setTheme, useTheme } from '@/lib/theme'
import { Button } from '@/ui/Button'
import { Field, Input, Segmented } from '@/ui/Field'
import formCss from '../auth/form.module.css'
import { PasswordField } from '../auth/PasswordField'
import { useFieldErrors } from '../auth/useFieldErrors'
import { newPasswordProblem } from '../auth/validate'
import { SaveRow } from './SaveRow'
import { Section } from './Section'
import css from './settings.module.css'
import { useUnsavedGuard } from './useUnsavedGuard'

export default function ProfilePage() {
  return (
    <div className={css.sections}>
      <Details />
      <Password />
      <Appearance />
    </div>
  )
}

function Details() {
  const user = useUser()
  /** Null until edited, so the field follows the saved name. */
  const [edited, setEdited] = useState<string | null>(null)
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const name = edited ?? user.name
  const dirty = name.trim() !== user.name
  useUnsavedGuard(dirty)
  const save = useAction(api.auth.updateProfile, {
    onSuccess: (saved, input) => {
      queryClient.setQueryData(keys.me, saved)
      // Keep anything typed while saving.
      setEdited((now) => (now?.trim() === input.name ? null : now))
    },
    onError: fromServer,
  })
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (dirty && !show({ name: name.trim() ? null : 'Enter your name.' })) save.mutate({ name: name.trim() })
  }
  return (
    <Section title="Your details">
      <form ref={form} noValidate onSubmit={submit} className={css.form}>
        <Field label="Name" error={errors.name} required className={formCss.field}>
          {(control) => (
            <Input
              {...control}
              name="name"
              autoComplete="name"
              maxLength={MAX.personName}
              value={name}
              onChange={(e) => {
                setEdited(e.target.value)
                clear('name')
              }}
            />
          )}
        </Field>
        <Field label="Email" hint="You sign in with this address. It can’t be changed." className={formCss.field}>
          {(control) => <Input {...control} name="email" type="email" autoComplete="email" readOnly value={user.email} className={formCss.readOnly} />}
        </Field>
        <SaveRow dirty={dirty} saving={save.isPending} saved={save.isSuccess} />
      </form>
    </Section>
  )
}

function Password() {
  const { hasPassword, email } = useUser()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const change = useAction(api.auth.changePassword, {
    success: hasPassword ? 'Password changed' : 'Password added',
    onSuccess: () => {
      setCurrent('')
      setNext('')
    },
    onError: fromServer,
  })
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!show({ current: hasPassword && !current ? 'Enter your current password.' : null, next: newPasswordProblem(next) })) change.mutate({ current, next })
  }
  return (
    <Section title="Password" text={hasPassword ? undefined : 'You sign in with Google, so this account has no password. Add one if you also want to sign in with your email.'}>
      <form ref={form} noValidate onSubmit={submit} className={css.form}>
        {/* Tells password managers which account this is for. */}
        <input hidden readOnly type="email" name="email" autoComplete="username" value={email} />
        {hasPassword && (
          <PasswordField
            label="Current password"
            name="current"
            kind="current"
            value={current}
            error={errors.current}
            onChange={(value) => {
              setCurrent(value)
              clear('current')
            }}
          />
        )}
        <PasswordField
          label="New password"
          name="next"
          kind="new"
          value={next}
          error={errors.next}
          onChange={(value) => {
            setNext(value)
            clear('next')
          }}
        />
        <div className={css.saveRow}>
          <Button type="submit" loading={change.isPending}>
            {hasPassword ? 'Change password' : 'Add password'}
          </Button>
        </div>
      </form>
    </Section>
  )
}

function Appearance() {
  const theme = useTheme()
  return (
    <Section title="Appearance" text="System follows your device. Your choice is kept in this browser.">
      <Segmented
        label="Appearance"
        value={theme}
        onChange={setTheme}
        className={css.start}
        options={[
          { value: 'system', label: 'System' },
          { value: 'light', label: 'Light' },
          { value: 'dark', label: 'Dark' },
        ]}
      />
    </Section>
  )
}
