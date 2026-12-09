import { useQuery } from '@tanstack/react-query'
import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { api } from '@/api'
import { useMe } from '@/api/queries'
import { Button } from '@/ui/Button'
import { EmptyState, Spinner } from '@/ui/Feedback'
import { PagePreview } from '@/ui/PagePreview'
import { openLink } from './openLink'
import css from './published.module.css'

/** A published page as its visitors see it, without any of the app around it. */
export default function PublishedPage({ slug, host, share }: { slug: string; host: 'public' | 'private'; share: string | undefined }) {
  const navigate = useNavigate()
  // Watching the session reloads the page when someone signs in or out, also in another tab.
  useMe()
  // Never served from cache: access can end at any moment.
  const query = useQuery({
    queryKey: ['publishing', 'page', host, slug, share ?? null],
    queryFn: () => api.publicPages.get({ slug, host, ...(share ? { share } : {}) }),
    staleTime: 0,
    gcTime: 0,
  })
  const page = query.data
  const redirect = page?.status === 'redirect' ? page.to : null
  useEffect(() => {
    if (redirect) void navigate({ href: redirect, replace: true })
  }, [navigate, redirect])
  const title = page?.status === 'ok' ? page.title : page?.status === 'unavailable' ? 'Page not available' : null
  useEffect(() => {
    if (title) document.title = title
  }, [title])

  return (
    <main className={css.page}>
      {host === 'private' && <meta name="robots" content="noindex" />}
      {page?.status === 'ok' ? (
        <PagePreview html={page.html} title={page.title} onLink={openLink} className={css.frame} />
      ) : page?.status === 'unavailable' ? (
        <Unavailable />
      ) : query.error ? (
        <div role="alert">
          <EmptyState title="This page didn’t load" action={<Button onClick={() => void query.refetch()}>Try again</Button>}>
            Check your connection and try again.
          </EmptyState>
        </div>
      ) : (
        <Spinner label="Loading the page" />
      )}
    </main>
  )
}

/** The same words for missing, private and expired, so a visitor learns nothing about the page. */
function Unavailable() {
  const me = useMe().data
  const { href } = useLocation()
  return (
    <div className={css.unavailable}>
      <h1>This page isn’t available</h1>
      <p>The link may be wrong, or the page may no longer be shared. Ask the person who sent it for a new link.</p>
      <p className={css.member}>{me ? <Link to="/">Go to your projects</Link> : <Link to="/sign-in" search={{ next: href }}>Workspace member? Sign in</Link>}</p>
    </div>
  )
}
