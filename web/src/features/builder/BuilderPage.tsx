import { Navigate } from '@tanstack/react-router'
import { useProject } from '@/api/queries'
import { useTitle } from '@/lib/useTitle'
import { LinkButton } from '@/ui/Button'
import { ErrorState, Loaded, Skeleton } from '@/ui/Feedback'
import { Builder } from './Builder'
import css from './builder.module.css'

export default function BuilderPage({ projectId }: { projectId: string }) {
  const query = useProject(projectId)
  useTitle(query.data?.name)
  return (
    <Loaded
      query={query}
      loading={<BuilderSkeleton />}
      error={(error) => (
        <main className={css.broken}>
          <ErrorState error={error} onRetry={() => void query.refetch()} {...(error.code === 'not_found' ? { title: 'This project isn’t here', action: <LinkButton to="/">Go home</LinkButton> } : {})} />
        </main>
      )}
    >
      {(project) => (project.status === 'draft' ? <Navigate to="/projects/$projectId/setup" params={{ projectId }} replace /> : <Builder project={project} />)}
    </Loaded>
  )
}

const BuilderSkeleton = () => (
  <div className={css.builder}>
    <div className={css.top}><Skeleton width="11rem" height="1.25rem" /></div>
    <div className={css.body}>
      <div className={css.side}><div className={css.logSkeleton}><Skeleton height="2rem" /><Skeleton width="70%" height="3.5rem" /><Skeleton width="90%" /><Skeleton width="60%" /></div></div>
      <div className={css.stageArea}><Skeleton height="100%" radius="var(--r-md)" /></div>
    </div>
  </div>
)
