import { MAX } from '@pageflow/shared'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button, LinkButton } from '@/ui/Button'
import { ErrorState, Loaded } from '@/ui/Feedback'
import { Field, Input } from '@/ui/Field'
import css from './auth.module.css'
import { AuthLayout, FieldSkeleton } from './AuthLayout'
import formCss from './form.module.css'
import { PasswordField } from './PasswordField'
import { setSessionUser } from './session'
import { useFieldErrors } from './useFieldErrors'
import { emailProblem, newPasswordProblem } from './validate'

/** The first screen of a new installation. The link to it is printed on the server. */
export default function OwnerSetupPage({ token }: { token: string }) {
  const navigate = useNavigate()
  const check = useQuery({ queryKey: ['public', 'setup', token], queryFn: () => api.auth.checkSetupToken(token), gcTime: 0, staleTime: Infinity })
  const create = useAction(api.auth.createOwner, {
    onSuccess: (user) => {
      setSessionUser(user)
      void navigate({ to: '/', replace: true })
    },
    onError: (error) => error.code === 'expired' || fromServer(error),
  })
  const [typed, setTyped] = useState<{ workspaceName?: string; name?: string; email?: string; password?: string }>({})
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const values = { workspaceName: check.data?.workspaceName ?? '', name: '', email: '', password: '', ...typed }
  const set = (name: keyof typeof values, value: string) => {
    setTyped((all) => ({ ...all, [name]: value }))
    clear(name)
  }
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    const problems = {
      workspaceName: values.workspaceName.trim() ? null : 'Enter a workspace name.',
      name: values.name.trim() ? null : 'Enter your name.',
      email: emailProblem(values.email),
      password: newPasswordProblem(values.password),
    }
    if (!show(problems)) create.mutate({ token, workspaceName: values.workspaceName.trim(), name: values.name.trim(), email: values.email.trim(), password: values.password })
  }

  if (check.error?.code === 'expired' || create.error?.code === 'expired')
    return (
      <AuthLayout title="This setup link no longer works" text="Setup links work once, for one day. To get a new one, run the setup command on the server again. If the workspace already has an owner, sign in.">
        <LinkButton to="/sign-in">Go to sign in</LinkButton>
      </AuthLayout>
    )
  return (
    <AuthLayout title="Set up Pageflow" text="Name your workspace and create the owner’s account. You can invite your team afterwards.">
      <Loaded
        query={check}
        loading={
          <>
            <FieldSkeleton />
            <FieldSkeleton />
            <FieldSkeleton />
            <FieldSkeleton />
          </>
        }
        error={(error) => <ErrorState error={error} title="We couldn’t check your link" onRetry={() => void check.refetch()} />}
      >
        {() => (
          <form ref={form} noValidate onSubmit={submit} className={css.form}>
            <Field label="Workspace name" error={errors.workspaceName} required className={formCss.field}>
              {(control) => <Input {...control} name="workspace" autoComplete="organization" maxLength={MAX.workspaceName} value={values.workspaceName} onChange={(e) => set('workspaceName', e.target.value)} />}
            </Field>
            <Field label="Your name" error={errors.name} required className={formCss.field}>
              {(control) => <Input {...control} name="name" autoComplete="name" maxLength={MAX.personName} value={values.name} onChange={(e) => set('name', e.target.value)} />}
            </Field>
            <Field label="Email" error={errors.email} required className={formCss.field}>
              {(control) => <Input {...control} name="email" type="email" autoComplete="username" maxLength={MAX.email} value={values.email} onChange={(e) => set('email', e.target.value)} />}
            </Field>
            <PasswordField label="Password" name="password" kind="new" value={values.password} error={errors.password} onChange={(value) => set('password', value)} />
            <Button type="submit" variant="primary" loading={create.isPending || create.isSuccess}>
              Create workspace
            </Button>
          </form>
        )}
      </Loaded>
    </AuthLayout>
  )
}
