import type { PageLink, ProjectDetail, Visibility } from '@pageflow/shared'
import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button } from '@/ui/Button'
import { Loaded, Skeleton } from '@/ui/Feedback'
import { Checkbox } from '@/ui/Field'
import css from './publishing.module.css'
import { SlugField, useSlugCheck } from './SlugField'
import { VisibilityChoice } from './VisibilityChoice'

interface FirstPublishProps {
  project: ProjectDetail
  /** Left from an earlier time online. */
  link: PageLink | null
  blocked: ReactNode
  onPublished: (link: PageLink) => void
}
export function FirstPublish(props: FirstPublishProps) {
  const { project, link } = props
  const suggestion = useQuery({ queryKey: ['publishing', project.id, 'suggestion'], queryFn: () => api.publishing.suggestSlug(project.id), enabled: !link, staleTime: 0, gcTime: 0 })
  if (link) return <PublishForm {...props} suggested={link.slug} />
  return (
    <Loaded query={suggestion} loading={<div className={css.stack}><Skeleton height="3.75rem" /><Skeleton height="6rem" /></div>}>
      {(slug) => <PublishForm {...props} suggested={slug} />}
    </Loaded>
  )
}

function PublishForm({ project, link, blocked, onPublished, suggested }: FirstPublishProps & { suggested: string }) {
  const [slug, setSlug] = useState(suggested)
  const [visibility, setVisibility] = useState<Visibility>(link?.visibility ?? 'private')
  const [listed, setListed] = useState(link?.visibility === 'public' ? !link.noindex : true)
  const check = useSlugCheck(project.id, slug, link?.slug)
  const publish = useAction(() => api.publishing.publish(project.id, { slug, visibility, noindex: visibility === 'private' || !listed }), {
    success: 'Your page is live',
    onSuccess: onPublished,
    onError: (e) => Boolean(e.fields['slug']),
  })
  return (
    <form
      className={css.stack}
      onSubmit={(e) => {
        e.preventDefault()
        if (!blocked && check.ok !== false && !publish.isPending) publish.mutate()
      }}
    >
      {link && <p className={css.quiet}>This page is offline. Publishing puts the latest version back online.</p>}
      <SlugField slug={slug} onChange={setSlug} visibility={visibility} error={check.reason ?? publish.error?.fields['slug'] ?? null} />
      <VisibilityChoice value={visibility} onChange={setVisibility} />
      {visibility === 'public' && <Checkbox label="Let search engines list this page" checked={listed} onChange={(e) => setListed(e.target.checked)} />}
      {blocked}
      <Button type="submit" variant="primary" disabled={Boolean(blocked) || check.ok === false} loading={publish.isPending}>Publish</Button>
    </form>
  )
}
