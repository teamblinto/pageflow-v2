import { Link } from '@tanstack/react-router'
import { useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { useAction, useMe, useSignInMethods } from '@/api/queries'
import { Button } from '@/ui/Button'
import { Notice } from '@/ui/Feedback'
import { Field, Input } from '@/ui/Field'
import css from './auth.module.css'
import { AuthLayout, FieldSkeleton } from './AuthLayout'
import formCss from './form.module.css'
import { GoogleMark } from './GoogleMark'
import { PasswordField } from './PasswordField'
import { setSessionUser, useLeaveTo } from './session'
import { useFieldErrors } from './useFieldErrors'
import { emailProblem } from './validate'

/** Why Google sign-in came back without a member. The server puts the code in the address. */
const PROBLEMS: Record<string, string> = {
  google_unknown: 'No member uses this Google account. Choose another one, or ask your workspace owner for an invite.',
  google_unverified: 'Google hasn’t verified this account’s email address. Use another account, or your password.',
  google_cancelled: 'Google sign-in was cancelled.',
  google_expired: 'Google sign-in took too long. Try again.',
  google_failed: 'Google sign-in didn’t work. Try again, or use your password.',
}

export default function SignInPage({ next, problem }: { next: string; problem: string | null }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const { form, errors, show, clear } = useFieldErrors()
  useLeaveTo(next, Boolean(useMe().data))

  const methods = useSignInMethods()
  const google = useAction(() => api.auth.signInWithGoogle(next), { onSuccess: setSessionUser })
  const signIn = useAction(api.auth.signIn, {
    onSuccess: setSessionUser,
    onError: (error) => error.code === 'invalid' && show({ password: error.message }),
  })
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!show({ email: emailProblem(email), password: password ? null : 'Enter your password.' })) signIn.mutate({ email, password })
  }
  // What is offered must not move under a hand that is already typing.
  if (methods.isPending)
    return (
      <AuthLayout title="Sign in to Pageflow">
        <div role="status">
          <span className="sr-only">Loading</span>
          <FieldSkeleton />
          <FieldSkeleton />
        </div>
      </AuthLayout>
    )
  return (
    <AuthLayout
      title="Sign in to Pageflow"
      foot={<p>Pageflow is by invitation only. To join, ask your workspace owner for an invite.</p>}
    >
      {problem && google.isIdle && signIn.isIdle && (
        <div className={css.problem}>
          <Notice tone="danger">{PROBLEMS[problem] ?? 'Signing in didn’t work. Try again.'}</Notice>
        </div>
      )}
      {methods.data?.google && (
        <>
          <Button icon={<GoogleMark />} loading={google.isPending} onClick={() => google.mutate()}>
            Continue with Google
          </Button>
          <p className={css.or}>or</p>
        </>
      )}
      <form ref={form} noValidate onSubmit={submit} className={css.form}>
        <Field label="Email" error={errors.email} required className={formCss.field}>
          {(control) => (
            <Input
              {...control}
              name="email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value)
                clear('email')
              }}
            />
          )}
        </Field>
        <div className={css.forgot}>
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
          <Link to="/forgot-password" className="text-link">
            Forgot password?
          </Link>
        </div>
        <Button type="submit" variant="primary" loading={signIn.isPending}>
          Sign in
        </Button>
      </form>
    </AuthLayout>
  )
}
