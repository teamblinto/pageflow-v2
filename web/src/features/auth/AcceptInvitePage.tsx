import { MAX } from '@pageflow/shared'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { useAction, useMe, useSignInMethods } from '@/api/queries'
import { Button, LinkButton } from '@/ui/Button'
import { ErrorState, Notice, Skeleton } from '@/ui/Feedback'
import { Field, Input } from '@/ui/Field'
import css from './auth.module.css'
import { AuthLayout, FieldSkeleton } from './AuthLayout'
import formCss from './form.module.css'
import { GoogleMark } from './GoogleMark'
import { googleProblem } from './googleProblem'
import { PasswordField } from './PasswordField'
import { setSessionUser } from './session'
import { useFieldErrors } from './useFieldErrors'
import { newPasswordProblem } from './validate'

export default function AcceptInvitePage({ token, problem }: { token: string; problem: string | null }) {
  const navigate = useNavigate()
  const me = useMe()
  const invite = useQuery({ queryKey: ['public', 'invite', token], queryFn: () => api.auth.getInvite(token), gcTime: 0, staleTime: Infinity })
  const methods = useSignInMethods()
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const signOut = useAction(api.auth.signOut, { onSuccess: () => setSessionUser(null) })
  const accept = useAction(api.auth.acceptInvite, {
    onSuccess: (user) => {
      setSessionUser(user)
      void navigate({ to: '/', replace: true })
    },
    onError: (error) => error.code === 'expired' || error.code === 'not_found' || fromServer(error),
  })
  const google = useAction(() => api.auth.signInWithGoogle({ invite: token }), {
    onSuccess: (user) => {
      setSessionUser(user)
      void navigate({ to: '/', replace: true })
    },
  })
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!show({ name: name.trim() ? null : 'Enter your name.', password: newPasswordProblem(password) })) accept.mutate({ token, name: name.trim(), password })
  }

  const unusable = [invite.error, accept.error].find((error) => error?.code === 'expired' || error?.code === 'not_found')
  if (unusable)
    return (
      <AuthLayout
        title={unusable.code === 'expired' ? 'This invite has expired' : 'This invite can’t be used'}
        text={unusable.code === 'expired' ? 'Invites work for 7 days. Ask the person who invited you for a new link.' : 'It may have been used already, or withdrawn. If you’ve joined, sign in. If not, ask for a new link.'}
      >
        {me.data ? <LinkButton to="/">Go to Pageflow</LinkButton> : <LinkButton to="/sign-in">Go to sign in</LinkButton>}
      </AuthLayout>
    )
  if (invite.error)
    return (
      <AuthLayout title="Your invite">
        <ErrorState error={invite.error} onRetry={() => void invite.refetch()} />
      </AuthLayout>
    )
  if (!invite.data || me.isPending || methods.isPending)
    return (
      <AuthLayout title={null} text={<Skeleton width="90%" height="1.3125rem" />}>
        <div role="status">
          <span className="sr-only">Loading your invite</span>
          <FieldSkeleton />
          <FieldSkeleton />
          <FieldSkeleton />
        </div>
      </AuthLayout>
    )

  const { email, workspaceName, workspaceLogo, invitedByName } = invite.data
  // Joining signs in, and that account must not be mistaken for an earlier one.
  if (me.data && accept.isIdle && google.isIdle)
    return (
      <AuthLayout logo={workspaceLogo} title="You’re already signed in" text={<>This invite to {workspaceName} is for {email}. You’re signed in as {me.data.email}. To accept it, sign out first.</>}>
        <div className={css.actions}>
          <Button variant="primary" loading={signOut.isPending} onClick={() => signOut.mutate()}>
            Sign out and accept
          </Button>
          <LinkButton to="/" variant="ghost">
            Stay signed in as {me.data.name}
          </LinkButton>
        </div>
      </AuthLayout>
    )
  return (
    <AuthLayout logo={workspaceLogo} title={`Join ${workspaceName}`} text={`${invitedByName} invited you to build landing pages together in Pageflow.`}>
      {problem && google.isIdle && accept.isIdle && (
        <div className={css.problem}>
          <Notice tone="danger">{googleProblem(problem)}</Notice>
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
        <Field label="Email" className={formCss.field}>
          {(control) => <Input {...control} name="email" type="email" autoComplete="username" readOnly value={email} className={formCss.readOnly} />}
        </Field>
        <Field label="Your name" error={errors.name} required className={formCss.field}>
          {(control) => (
            <Input
              {...control}
              name="name"
              autoComplete="name"
              maxLength={MAX.personName}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                clear('name')
              }}
            />
          )}
        </Field>
        <PasswordField
          label="Password"
          name="password"
          kind="new"
          value={password}
          error={errors.password}
          onChange={(value) => {
            setPassword(value)
            clear('password')
          }}
        />
        <Button type="submit" variant="primary" loading={accept.isPending || accept.isSuccess}>
          Join workspace
        </Button>
      </form>
    </AuthLayout>
  )
}
