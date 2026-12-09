import { MAX, type Invite } from '@pageflow/shared'
import { useRef, useState, type ReactNode, type SubmitEvent } from 'react'
import { api } from '@/api'
import { useAction, useInvites } from '@/api/queries'
import { Button } from '@/ui/Button'
import { CopyButton, Loaded, Time } from '@/ui/Feedback'
import { Dialog, useConfirm } from '@/ui/Dialog'
import { Field, Input } from '@/ui/Field'
import formCss from '../auth/form.module.css'
import { useFieldErrors } from '../auth/useFieldErrors'
import { emailProblem } from '../auth/validate'
import { RowsSkeleton } from './RowsSkeleton'
import { Section } from './Section'
import css from './settings.module.css'

interface NewLink {
  invite: Invite
  url: string
}
/** Owner only. The invite form above the people, open invites below. */
export function InviteMembers({ children }: { children: ReactNode }) {
  const [email, setEmail] = useState('')
  const [link, setLink] = useState<NewLink | null>(null)
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const invite = useAction(api.members.invite, {
    onSuccess: (created) => {
      setEmail('')
      setLink(created)
    },
    onError: fromServer,
  })
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!show({ email: emailProblem(email) })) invite.mutate(email.trim())
  }
  return (
    <>
      <Section title="Invite someone" text="Members can use and change every project, form and template.">
        <form ref={form} noValidate onSubmit={submit} className={css.inline}>
          <Field label="Email" error={errors.email} required className={formCss.field}>
            {(control) => (
              <Input
                {...control}
                name="email"
                type="email"
                maxLength={MAX.email}
                autoComplete="off"
                placeholder="name@studio.com"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  clear('email')
                }}
              />
            )}
          </Field>
          <Button type="submit" variant="primary" loading={invite.isPending}>
            Create invite
          </Button>
        </form>
      </Section>
      {children}
      <OpenInvites onLink={setLink} />
      <Dialog
        open={link !== null}
        onClose={() => setLink(null)}
        lightDismiss={false}
        title="Invite created"
        description={<>We’re emailing this link to {link?.invite.email}. You can also send it yourself: copy it now, because it won’t be shown again. It works once and expires in 7 days.</>}
        footer={
          <>
            <Button onClick={() => setLink(null)}>Done</Button>
            <CopyButton value={link?.url ?? ''} size="md" variant="primary" />
          </>
        }
      >
        <Input readOnly aria-label="Invite link" value={link?.url ?? ''} onFocus={(e) => e.target.select()} />
      </Dialog>
    </>
  )
}

function OpenInvites({ onLink }: { onLink: (link: NewLink) => void }) {
  const invites = useInvites()
  const confirm = useConfirm()
  const heading = useRef<HTMLHeadingElement>(null)
  const resend = useAction((invite: Invite) => api.members.resendInvite(invite.id), { onSuccess: onLink })
  const revoke = useAction((invite: Invite) => api.members.revokeInvite(invite.id), {
    success: (_, invite) => (invite.status === 'pending' ? `Invite for ${invite.email} revoked` : `Invite for ${invite.email} removed`),
    onSuccess: () => heading.current?.focus(),
  })
  const askRevoke = async (invite: Invite) => {
    const ok = invite.status === 'expired' || (await confirm({ title: 'Revoke this invite?', body: <>The link sent to {invite.email} stops working.</>, confirmLabel: 'Revoke', danger: true }))
    if (ok) revoke.mutate(invite)
  }
  return (
    <Section title="Invites" headingRef={heading} text={invites.data?.length ? 'A new link replaces the old one.' : undefined}>
      <Loaded query={invites} loading={<RowsSkeleton count={2} />}>
        {(all) =>
          all.length === 0 ? (
            <p className="muted">No one is waiting to join.</p>
          ) : (
            <ul className={css.rows}>
              {all.map((invite) => (
                <li key={invite.id} className={css.row}>
                  <div className={css.rowMain}>
                    <p className={css.rowTitle}>{invite.email}</p>
                    <p className={css.rowText}>
                      {invite.status === 'expired' ? 'Expired' : 'Waiting to join, expires'} <Time iso={invite.expiresAt} />
                    </p>
                  </div>
                  <div className={css.rowAction}>
                    <Button size="sm" aria-label={`New link for ${invite.email}`} loading={resend.isPending && resend.variables.id === invite.id} onClick={() => resend.mutate(invite)}>
                      New link
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`${invite.status === 'expired' ? 'Remove' : 'Revoke'} invite for ${invite.email}`}
                      loading={revoke.isPending && revoke.variables.id === invite.id}
                      onClick={() => void askRevoke(invite)}
                    >
                      {invite.status === 'expired' ? 'Remove' : 'Revoke'}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </Section>
  )
}
