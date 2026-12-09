import { Link } from '@tanstack/react-router'
import { useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button, LinkButton } from '@/ui/Button'
import { Field, Input } from '@/ui/Field'
import css from './auth.module.css'
import { AuthLayout } from './AuthLayout'
import formCss from './form.module.css'
import { useFieldErrors } from './useFieldErrors'
import { emailProblem } from './validate'

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const { form, errors, show, clear } = useFieldErrors()
  const request = useAction(api.auth.requestPasswordReset)
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!show({ email: emailProblem(email) })) request.mutate(email.trim())
  }

  if (request.isSuccess)
    return (
      <AuthLayout
        title="Check your email"
        text={<>If {request.variables} belongs to a member, a link to choose a new password is on its way. It works for one hour.</>}
        foot={
          import.meta.env.DEV && (
            <p>
              For review, no email is sent:{' '}
              <Link to="/reset-password/$token" params={{ token: 'reset-maya' }} className="text-link">
                open a reset link
              </Link>
            </p>
          )
        }
      >
        <div className={css.actions}>
          <LinkButton to="/sign-in">Back to sign in</LinkButton>
          <Button variant="ghost" onClick={() => request.reset()}>
            Use another address
          </Button>
        </div>
      </AuthLayout>
    )
  return (
    <AuthLayout title="Reset your password" text="Enter the email you sign in with and we’ll send you a link.">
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
        <div className={css.actions}>
          <Button type="submit" variant="primary" loading={request.isPending}>
            Send link
          </Button>
          <LinkButton to="/sign-in" variant="ghost">
            Back to sign in
          </LinkButton>
        </div>
      </form>
    </AuthLayout>
  )
}
