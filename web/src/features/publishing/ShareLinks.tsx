import { MAX, type PageLink } from '@pageflow/shared'
import { useState } from 'react'
import { api } from '@/api'
import { useAction, useWorkspace } from '@/api/queries'
import { formatDate, plural } from '@/lib/format'
import { Button } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { CopyButton, Time } from '@/ui/Feedback'
import { Field, Input, Select } from '@/ui/Field'
import css from './publishing.module.css'

const DAYS = [1, 3, 7, 14, 30]
const isPast = (iso: string) => Date.parse(iso) < Date.now()

/** Lets a client open a private page without an account. */
export function ShareLinks({ link }: { link: PageLink }) {
  const confirm = useConfirm()
  const usual = useWorkspace().data?.shareLinkDays ?? 7
  const [label, setLabel] = useState('')
  const [days, setDays] = useState<number | null>(null)
  const create = useAction((input: { label: string; days: number }) => api.publishing.createShareLink(link.projectId, input), { onSuccess: () => setLabel('') })
  const revoke = useAction((id: string) => api.publishing.revokeShareLink(link.projectId, id), { success: 'Share link revoked' })
  const links = link.shareLinks.filter((s) => !s.revokedAt)
  const made = create.data && !link.shareLinks.some((s) => s.id === create.data.id && s.revokedAt) ? create.data : null
  const askToRevoke = async (id: string, name: string) => {
    const ok = await confirm({ title: `Revoke “${name}”?`, body: 'Anyone using this link will see “This page isn’t available”. Other links keep working.', confirmLabel: 'Revoke', danger: true })
    if (ok) revoke.mutate(id)
  }
  return (
    <section className={css.section} aria-labelledby="share-title">
      <div>
        <h2 id="share-title">Share links</h2>
        <p className={css.quiet}>For clients without an account. Each link expires by itself.</p>
      </div>
      <form
        className={css.shareForm}
        onSubmit={(e) => {
          e.preventDefault()
          if (!create.isPending) create.mutate({ label, days: days ?? usual })
        }}
      >
        <Field label="Link name">{(p) => <Input {...p} placeholder="Client review" maxLength={MAX.shareLabel} value={label} onChange={(e) => setLabel(e.target.value)} />}</Field>
        <Field label="Expires after">
          {(p) => (
            <Select {...p} value={days ?? usual} onChange={(e) => setDays(Number(e.target.value))}>
              {[...new Set([...DAYS, usual])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{plural(n, 'day')}</option>)}
            </Select>
          )}
        </Field>
        <Button type="submit" loading={create.isPending}>Create link</Button>
      </form>
      <div role="status" className={css.madeRegion}>
        {made?.url && (
          <div className={css.made}>
            <p>Copy the link for <strong>{made.label}</strong> now. It won’t be shown again.</p>
            <div className={css.copyRow}>
              <Input readOnly aria-label="New share link" value={made.url} onFocus={(e) => e.currentTarget.select()} />
              <CopyButton value={made.url} size="md" label="Copy" />
            </div>
          </div>
        )}
      </div>
      {links.length > 0 && (
        <ul className={css.rows}>
          {links.map((s) => {
            const past = isPast(s.expiresAt)
            return (
              <li key={s.id}>
                <div>
                  <p className={css.rowTitle}>{s.label}</p>
                  <p className={css.quiet}>{past ? `Expired ${formatDate(s.expiresAt)}` : <>Expires <Time iso={s.expiresAt} /></>}</p>
                </div>
                {!past && (
                  <Button size="sm" variant="ghost" loading={revoke.isPending && revoke.variables === s.id} onClick={() => void askToRevoke(s.id, s.label)}>
                    Revoke<span className="sr-only"> {s.label}</span>
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
