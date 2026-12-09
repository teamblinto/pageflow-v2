import { Link } from '@tanstack/react-router'
import { useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { useAction, useMe } from '@/api/queries'
import { DevSignIn } from '@/app/DevSignIn'
import { Button } from '@/ui/Button'
import { Field, Input } from '@/ui/Field'
import css from './auth.module.css'
import { AuthLayout } from './AuthLayout'
import formCss from './form.module.css'
import { GoogleMark } from './GoogleMark'
import { PasswordField } from './PasswordField'
import { setSessionUser, useLeaveTo } from './session'
import { useFieldErrors } from './useFieldErrors'
import { emailProblem } from './validate'

export default function SignInPage({ next }: { next: string }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const { form, errors, show, clear } = useFieldErrors()
  useLeaveTo(next, Boolean(useMe().data))

  const google = useAction(api.auth.signInWithGoogle, { onSuccess: setSessionUser })
  const signIn = useAction(api.auth.signIn, {
    onSuccess: setSessionUser,
    onError: (error) => error.code === 'invalid' && show({ password: error.message }),
  })
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!show({ email: emailProblem(email), password: password ? null : 'Enter your password.' })) signIn.mutate({ email, password })
  }
  return (
    <AuthLayout
      title="Sign in to Pageflow"
      foot={
        <>
          <p>Pageflow is by invitation only. To join, ask your workspace owner for an invite.</p>
          {import.meta.env.DEV && <DevSignIn next={next} />}
        </>
      }
    >
      <Button icon={<GoogleMark />} loading={google.isPending} onClick={() => google.mutate()}>
        Continue with Google
      </Button>
      <p className={css.or}>or</p>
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
