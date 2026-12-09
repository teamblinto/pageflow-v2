import { ApiError } from '@pageflow/shared'
import { Link } from '@tanstack/react-router'
import { useEffect, useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { useUser } from '@/app/AppShell'
import { Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { PasswordField } from '../auth/PasswordField'
import { useFieldErrors } from '../auth/useFieldErrors'
import css from './settings.module.css'

/** Runs the action, asking for the password first when the server wants it. Null when the person backed out. */
export type Guard = <T>(action: () => Promise<T>) => Promise<T | null>

export function useReauth() {
  const [pending, setPending] = useState<{ resolve: (confirmed: boolean) => void } | null>(null)
  const guard: Guard = async (action) => {
    try {
      return await action()
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'reauth_required') throw error
    }
    const confirmed = await new Promise<boolean>((resolve) => setPending({ resolve }))
    return confirmed ? action() : null
  }
  const answer = (confirmed: boolean) => {
    pending?.resolve(confirmed)
    setPending(null)
  }
  const dialog = pending && <ReauthDialog onConfirmed={() => answer(true)} onCancel={() => answer(false)} />
  return { guard, dialog }
}

function ReauthDialog({ onConfirmed, onCancel }: { onConfirmed: () => void; onCancel: () => void }) {
  const { hasPassword, email } = useUser()
  const [password, setPassword] = useState('')
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const confirm = useAction(api.auth.reauthenticate, { onSuccess: onConfirmed, onError: fromServer })
  // The dialog opens on its close button. The only thing to do here is type.
  useEffect(() => form.current?.querySelector<HTMLInputElement>('[name=password]')?.focus(), [form])
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!show({ password: password ? null : 'Enter your password.' })) confirm.mutate(password)
  }
  if (!hasPassword)
    return (
      <Dialog open onClose={onCancel} size="sm" title="Add a password first" footer={<Button onClick={onCancel}>Close</Button>}>
        <p>
          Changing an AI connection needs your Pageflow password, and this account has none.{' '}
          <Link to="/settings/profile" className="text-link">
            Add one in Profile
          </Link>
          , then come back.
        </p>
      </Dialog>
    )
  return (
    <Dialog open onClose={onCancel} lightDismiss={false} size="sm" title="Confirm it’s you" description="Enter your Pageflow password to change AI connections.">
      <form ref={form} noValidate onSubmit={submit} className={css.dialogForm}>
        {/* Tells password managers which account this is for. */}
        <input hidden readOnly type="email" name="email" autoComplete="username" value={email} />
        <PasswordField
          label="Password"
          name="password"
          kind="current"
          value={password}
          error={errors.password}
          onChange={(value) => {
            setPassword(value)
            clear('password')
          }}
        />
        <div className={css.dialogActions}>
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" variant="primary" loading={confirm.isPending}>
            Continue
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
