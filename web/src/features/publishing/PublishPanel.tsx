import type { PageLink, ProjectDetail } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useRef } from 'react'
import { keys, usePageLink } from '@/api/queries'
import { plural } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { Loaded, Notice, Skeleton } from '@/ui/Feedback'
import { FirstPublish } from './FirstPublish'
import { LivePage } from './LivePage'
import css from './publishing.module.css'

interface PublishPanelProps {
  project: ProjectDetail
  open: boolean
  /** Some typed edits haven't reached the server. */
  unsaved: boolean
  onClose: () => void
  /** Goes to what has to be fixed first. */
  onReview: () => void
}
export function PublishPanel({ open, onClose, ...rest }: PublishPanelProps) {
  return (
    <Dialog open={open} onClose={onClose} title="Publish" placement="right" className={css.panel}>
      <Contents {...rest} />
    </Dialog>
  )
}

function Contents({ project, unsaved, onReview }: Omit<PublishPanelProps, 'open' | 'onClose'>) {
  const client = useQueryClient()
  const query = usePageLink(project.id)
  const root = useRef<HTMLDivElement>(null)
  const store = (link: PageLink) => {
    // Going online or offline replaces the whole panel, with the button that was pressed.
    if (Boolean(link.live) !== Boolean(query.data?.live)) requestAnimationFrame(() => root.current?.closest('dialog')?.querySelector('h1')?.focus())
    client.setQueryData(keys.pageLink(project.id), link)
    const publication = link.live ? { state: link.visibility, slug: link.slug, hasChanges: link.hasChanges } : null
    client.setQueryData<ProjectDetail>(keys.project(project.id), (now) => now && { ...now, publication })
    void client.invalidateQueries({ queryKey: keys.project(project.id) })
  }
  const errors = project.checks.filter((c) => c.severity === 'error').length
  const review = <Button size="sm" onClick={onReview}>Review</Button>
  const blocked =
    project.status === 'building' ? <Notice>The page is still being built. You can publish when it’s finished.</Notice>
      : project.status !== 'ready' || !project.content ? <Notice tone="warning" action={project.content && review}>{errors ? `Fix ${plural(errors, 'thing')} on the page first.` : 'The page isn’t finished yet.'}</Notice>
        : unsaved ? <Notice tone="warning" action={review}>Some of your edits aren’t saved yet.</Notice> : null
  return (
    <div ref={root}>
      <Loaded query={query} loading={<div className={css.stack}><Skeleton height="3.75rem" /><Skeleton height="6rem" /><Skeleton height="2.25rem" /></div>}>
        {(link) => (link?.live ? <LivePage link={link} hasChanges={project.publication?.hasChanges ?? false} blocked={blocked} onChange={store} /> : <FirstPublish project={project} link={link} blocked={blocked} onPublished={store} />)}
      </Loaded>
    </div>
  )
}
