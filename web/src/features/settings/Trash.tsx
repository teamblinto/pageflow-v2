import type { TrashItem } from '@pageflow/shared'
import { useRef } from 'react'
import { api } from '@/api'
import { useAction, useMembers, useTrash } from '@/api/queries'
import { useUser } from '@/app/AppShell'
import { plural } from '@/lib/format'
import { Button } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { Loaded, Time } from '@/ui/Feedback'
import { RowsSkeleton } from './RowsSkeleton'
import { Section } from './Section'
import css from './settings.module.css'

const kinds = {
  project: { label: 'Project', loses: 'Its page, history and link are deleted too.' },
  form: { label: 'Form', loses: 'Every response to it is deleted too.' },
  template: { label: 'Template', loses: 'Projects that already use it keep working.' },
} as const

const daysLeft = (iso: string) => plural(Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000)), 'day')

export function Trash() {
  const isOwner = useUser().role === 'owner'
  const trash = useTrash()
  const members = useMembers().data
  const confirm = useConfirm()
  const heading = useRef<HTMLHeadingElement>(null)
  const restore = useAction((item: TrashItem) => api.trash.restore(item.kind, item.id), {
    success: (_, item) => `“${item.label}” was restored`,
    onSuccess: () => heading.current?.focus(),
  })
  const purge = useAction((item: TrashItem) => api.trash.purge(item.kind, item.id), {
    success: (_, item) => `“${item.label}” was permanently deleted`,
    onSuccess: () => heading.current?.focus(),
  })
  const askPurge = async (item: TrashItem) => {
    const ok = await confirm({ title: `Permanently delete “${item.label}”?`, body: `${kinds[item.kind].loses} This can’t be undone.`, confirmLabel: 'Delete permanently', danger: true })
    if (ok) purge.mutate(item)
  }
  return (
    <Section
      title="Trash"
      headingRef={heading}
      text={`Deleted projects, forms and templates stay here for 30 days. A restored project’s page stays offline until you publish it again.${isOwner ? '' : ' Only the owner can delete items permanently.'}`}
    >
      <Loaded query={trash} loading={<RowsSkeleton count={2} />}>
        {(items) =>
          items.length === 0 ? (
            <p className="muted">The trash is empty.</p>
          ) : (
            <ul className={css.rows}>
              {items.map((item) => {
                const by = members?.find((member) => member.id === item.deletedBy)?.name
                return (
                  <li key={item.id} className={css.row}>
                    <div className={css.rowMain}>
                      <p className={css.rowTitle}>{item.label}</p>
                      <p className={css.rowText}>
                        {kinds[item.kind].label}, deleted <Time iso={item.deletedAt} />
                        {by && ` by ${by}`}. {daysLeft(item.purgesAt)} left.
                      </p>
                    </div>
                    <div className={css.rowAction}>
                      <Button size="sm" aria-label={`Restore ${item.label}`} loading={restore.isPending && restore.variables.id === item.id} onClick={() => restore.mutate(item)}>
                        Restore
                      </Button>
                      {isOwner && (
                        <Button size="sm" variant="ghost" aria-label={`Delete ${item.label} permanently`} loading={purge.isPending && purge.variables.id === item.id} onClick={() => void askPurge(item)}>
                          Delete
                        </Button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )
        }
      </Loaded>
    </Section>
  )
}
