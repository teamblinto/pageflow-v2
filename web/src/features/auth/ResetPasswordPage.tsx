import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button, LinkButton } from '@/ui/Button'
import { ErrorState, Loaded, Skeleton } from '@/ui/Feedback'
import css from './auth.module.css'
import { AuthLayout, FieldSkeleton } from './AuthLayout'
import { PasswordField } from './PasswordField'
import { setSessionUser } from './session'
import { useFieldErrors } from './useFieldErrors'
import { newPasswordProblem } from './validate'

export default function ResetPasswordPage({ token }: { token: string }) {
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const check = useQuery({ queryKey: ['public', 'reset', token], queryFn: () => api.auth.checkResetToken(token), gcTime: 0, staleTime: Infinity })
  const reset = useAction(api.auth.resetPassword, {
    success: 'Password changed. You’re signed in.',
    onSuccess: (user) => {
      setSessionUser(user)
      void navigate({ to: '/', replace: true })
    },
    onError: (error) => error.code === 'expired' || fromServer(error),
  })
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!show({ password: newPasswordProblem(password) })) reset.mutate({ token, password })
  }

  if (check.error?.code === 'expired' || reset.error?.code === 'expired')
    return (
      <AuthLayout title="This link no longer works" text="Reset links work once, for one hour. Ask for a new one and use the latest email.">
        <div className={css.actions}>
          <LinkButton to="/forgot-password" variant="primary">
            Get a new link
          </LinkButton>
          <LinkButton to="/sign-in" variant="ghost">
            Back to sign in
          </LinkButton>
        </div>
      </AuthLayout>
    )
  return (
    <AuthLayout title="Choose a new password" text={check.data ? `For ${check.data.email}` : check.error ? null : <Skeleton width="60%" height="1.3125rem" />}>
      <Loaded
        query={check}
        loading={
          <>
            <FieldSkeleton />
            <Skeleton height="var(--control)" radius="var(--r-md)" />
          </>
        }
        error={(error) => <ErrorState error={error} title="We couldn’t check your link" onRetry={() => void check.refetch()} />}
      >
        {({ email }) => (
          <form ref={form} noValidate onSubmit={submit} className={css.form}>
            {/* Tells password managers which account this is for. */}
            <input hidden readOnly type="email" name="email" autoComplete="username" value={email} />
            <PasswordField
              label="New password"
              name="password"
              kind="new"
              value={password}
              error={errors.password}
              onChange={(value) => {
                setPassword(value)
                clear('password')
              }}
            />
            <Button type="submit" variant="primary" loading={reset.isPending}>
              Save and sign in
            </Button>
          </form>
        )}
      </Loaded>
    </AuthLayout>
  )
}
