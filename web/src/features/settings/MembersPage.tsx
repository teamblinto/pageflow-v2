import type { User } from '@pageflow/shared'
import { useRef } from 'react'
import { api } from '@/api'
import { useAction, useMembers } from '@/api/queries'
import { useUser } from '@/app/AppShell'
import { Button } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { Avatar, Loaded, Time } from '@/ui/Feedback'
import { InviteMembers } from './InviteMembers'
import { RowsSkeleton } from './RowsSkeleton'
import { Section } from './Section'
import css from './settings.module.css'

export default function MembersPage() {
  const me = useUser()
  const isOwner = me.role === 'owner'
  const members = useMembers()
  const confirm = useConfirm()
  const heading = useRef<HTMLHeadingElement>(null)
  const remove = useAction((person: User) => api.members.remove(person.id), {
    success: (_, person) => `${person.name} was removed`,
    onSuccess: () => heading.current?.focus(),
  })
  const askRemove = async (person: User) => {
    const ok = await confirm({
      title: `Remove ${person.name}?`,
      body: 'They’re signed out straight away and any AI work they started stops. Everything they made stays in the workspace. To come back, they’ll need a new invite.',
      confirmLabel: 'Remove',
      danger: true,
    })
    if (ok) remove.mutate(person)
  }
  const people = (
    <Section title="People" headingRef={heading} text={isOwner ? undefined : 'Everyone here shares all projects, forms and templates. Only the owner can invite or remove people.'}>
      <Loaded query={members} loading={<RowsSkeleton count={4} avatar />}>
        {(all) => (
          <ul className={css.rows}>
            {all.map((person) => (
              <li key={person.id} className={css.row}>
                <Avatar name={person.name} size={32} />
                <div className={css.rowMain}>
                  <p className={css.rowTitle}>
                    {person.name}
                    {person.id === me.id && <span className="muted"> (you)</span>}
                  </p>
                  <p className={css.rowText}>{person.email}</p>
                </div>
                <p className={css.rowMeta}>
                  <span>{person.role === 'owner' ? 'Owner' : 'Member'}</span>
                  <span className="muted">{person.id === me.id ? 'Active now' : person.lastActiveAt ? <>Active <Time iso={person.lastActiveAt} /></> : 'Not active yet'}</span>
                </p>
                {isOwner && (
                  <div className={css.rowAction}>
                    {person.role !== 'owner' && (
                      <Button size="sm" variant="ghost" aria-label={`Remove ${person.name}`} loading={remove.isPending && remove.variables.id === person.id} onClick={() => void askRemove(person)}>
                        Remove
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </Section>
  )
  return <div className={css.sections}>{isOwner ? <InviteMembers>{people}</InviteMembers> : people}</div>
}
