import type { PageLink, PublishInput, Visibility } from '@pageflow/shared'
import { ExternalLink } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { api } from '@/api'
import { useAction, useMembers } from '@/api/queries'
import { formatDateTime } from '@/lib/format'
import { AnchorButton, Button } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { CopyButton, Time } from '@/ui/Feedback'
import { Switch } from '@/ui/Field'
import css from './publishing.module.css'
import { ShareLinks } from './ShareLinks'
import { SlugField, useSlugCheck } from './SlugField'
import { VisibilityChoice } from './VisibilityChoice'

interface LivePageProps {
  link: PageLink
  /** From the project, which every edit keeps up to date. */
  hasChanges: boolean
  blocked: ReactNode
  onChange: (link: PageLink) => void
}
export function LivePage({ link, hasChanges, blocked, onChange }: LivePageProps) {
  const { projectId, live, visibility } = link
  const confirm = useConfirm()
  const members = useMembers().data
  const [renaming, setRenaming] = useState(false)
  const renameButton = useRef<HTMLButtonElement>(null)
  const nameOf = (id: string) => members?.find((m) => m.id === id)?.name ?? 'a former member'
  const publish = useAction(() => api.publishing.publish(projectId, { slug: link.slug, visibility, noindex: link.noindex }), { success: 'Your changes are live', onSuccess: onChange })
  const update = useAction((patch: Partial<PublishInput>) => api.publishing.updateLink(projectId, patch), { onSuccess: onChange })
  const rollback = useAction((id: string) => api.publishing.rollback(projectId, id), { success: 'That version is live again', onSuccess: onChange })
  const unpublish = useAction(() => api.publishing.unpublish(projectId), { success: 'Your page is offline', onSuccess: onChange })

  const changeVisibility = async (next: Visibility) => {
    const ok = await confirm(
      next === 'public'
        ? { title: 'Make this page public?', body: 'Anyone with the address can open it without signing in. Share links you’ve sent will lead to the public page.', confirmLabel: 'Make public' }
        : { title: 'Make this page private?', body: 'Visitors to the public address will see “This page isn’t available”. Members and people with a share link can open the page at its private address.', confirmLabel: 'Make private' },
    )
    if (ok) update.mutate({ visibility: next, noindex: next === 'private' })
  }
  const askToUnpublish = async () => {
    const ok = await confirm({ title: 'Take this page offline?', body: `${link.displayUrl} stops working at once, for everyone. The address stays reserved, so you can publish there again.`, confirmLabel: 'Unpublish', danger: true })
    if (ok) unpublish.mutate()
  }
  return (
    <div className={css.stack}>
      <div className={css.section}>
        <div>
          <p className={css.url}>{link.displayUrl}</p>
          {live && <p className={css.quiet}>Published <Time iso={live.createdAt} /> by {nameOf(live.createdBy)}</p>}
        </div>
        {renaming ? (
          <Rename
            link={link}
            onDone={(next) => {
              setRenaming(false)
              requestAnimationFrame(() => renameButton.current?.focus())
              if (next) onChange(next)
            }}
          />
        ) : (
          <div className={css.actions}>
            <CopyButton value={link.url} />
            <AnchorButton href={link.url} target="_blank" rel="noreferrer" size="sm" icon={<ExternalLink size={15} aria-hidden />}>Open page</AnchorButton>
            <Button ref={renameButton} size="sm" onClick={() => setRenaming(true)}>Change address</Button>
          </div>
        )}
      </div>
      {hasChanges && (
        <div className={css.section}>
          <p>You’ve made changes that visitors don’t see yet.</p>
          {blocked}
          <Button variant="primary" disabled={Boolean(blocked)} loading={publish.isPending} onClick={() => publish.mutate()}>Publish changes</Button>
        </div>
      )}
      <VisibilityChoice value={visibility} disabled={update.isPending} onChange={(next) => void changeVisibility(next)} />
      {visibility === 'public' && <Switch label="Search engines" hint="Let them list this page." checked={!link.noindex} disabled={update.isPending} onChange={(on) => update.mutate({ noindex: !on })} />}
      {visibility === 'private' && <ShareLinks link={link} />}
      {link.publications.length > 1 && (
        <section className={css.section} aria-labelledby="published-title">
          <h2 id="published-title">Published versions</h2>
          <ul className={css.rows}>
            {link.publications.map((p) => (
              <li key={p.id}>
                <div>
                  <p className={css.rowTitle}>{formatDateTime(p.createdAt)}</p>
                  <p className={css.quiet}>{nameOf(p.createdBy)}</p>
                </div>
                {p.live ? (
                  <span className={css.quiet}>Live now</span>
                ) : (
                  <Button size="sm" variant="ghost" loading={rollback.isPending && rollback.variables === p.id} onClick={() => rollback.mutate(p.id)}>
                    Roll back<span className="sr-only"> to {formatDateTime(p.createdAt)}</span>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className={css.end}>
        <Button size="sm" variant="ghost" loading={unpublish.isPending} onClick={() => void askToUnpublish()}>Unpublish</Button>
      </div>
    </div>
  )
}

function Rename({ link, onDone }: { link: PageLink; onDone: (link?: PageLink) => void }) {
  const [slug, setSlug] = useState(link.slug)
  const check = useSlugCheck(link.projectId, slug, link.slug)
  const save = useAction(() => api.publishing.updateLink(link.projectId, { slug }), { success: 'Address changed', onSuccess: (next) => onDone(next), onError: (e) => Boolean(e.fields['slug']) })
  return (
    <form
      className={css.section}
      onSubmit={(e) => {
        e.preventDefault()
        if (slug === link.slug) onDone()
        else if (check.ok !== false && !save.isPending) save.mutate()
      }}
    >
      <SlugField startFocused slug={slug} onChange={setSlug} visibility={link.visibility} error={check.reason ?? save.error?.fields['slug'] ?? null} hint="The old address will lead to the new one." />
      <div className={css.actions}>
        <Button type="submit" size="sm" disabled={check.ok === false} loading={save.isPending}>Save address</Button>
        <Button size="sm" variant="ghost" onClick={() => onDone()}>Cancel</Button>
      </div>
    </form>
  )
}
