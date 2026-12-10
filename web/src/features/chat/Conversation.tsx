import type { RevisionPart } from '@pageflow/shared'
import { Link, Navigate, useNavigate } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { api } from '@/api'
import { useThread } from '@/api/queries'
import { ChatLog } from '@/chat/ChatLog'
import { useModelChoice } from '@/chat/useModelChoice'
import { useTitle } from '@/lib/useTitle'
import { LinkButton } from '@/ui/Button'
import { EmptyState, Loaded, Skeleton } from '@/ui/Feedback'
import { ChatComposer } from './ChatComposer'
import css from './chatPage.module.css'
import { ConfirmationCard } from './ConfirmationCard'
import { ThreadMenu } from './ThreadMenu'

export function Conversation({ threadId, leading }: { threadId: string; leading: ReactNode }) {
  const query = useThread(threadId)
  const navigate = useNavigate()
  // Also when it was deleted in another tab while open here.
  const missing = query.error?.code === 'not_found'
  const thread = missing ? undefined : query.data
  const title = thread?.title ?? (missing ? 'Chat not found' : 'Chat')
  useTitle(title)
  const choice = useModelChoice(thread?.lastRun)

  // Build conversations live next to their page.
  if (thread?.projectId) return <Navigate to="/projects/$projectId" params={{ projectId: thread.projectId }} replace />
  return (
    <section className={css.chat} aria-labelledby="chat-title">
      <header className={css.bar}>
        {leading}
        <h1 id="chat-title" className={thread ? 'truncate' : 'sr-only'} title={title}>{title}</h1>
        {thread && <ThreadMenu thread={thread} onDeleted={() => void navigate({ to: '/chat', replace: true })} />}
      </header>
      {missing ? (
        <EmptyState title="This chat isn’t here" action={<LinkButton to="/chat">New chat</LinkButton>}>It was deleted, or it belongs to someone else.</EmptyState>
      ) : (
        <Loaded query={query} loading={<LogSkeleton />}>
          {(data) => (
            <>
              <ChatLog thread={data} choice={choice} className={css.log} renderConfirmation={(part) => <ConfirmationCard key={part.id} part={part} />} renderRevision={(part) => <RevisionLine part={part} projectId={data.projectId} />} />
              <div className={css.dock}>
                <ChatComposer
                  thread={data}
                  choice={choice}
                  placeholder={data.activeRun?.status === 'waiting' ? 'Answer the request to continue' : 'Reply, or type @ to mention something'}
                  send={(message) => api.threads.send(threadId, message)}
                />
              </div>
            </>
          )}
        </Loaded>
      )}
    </section>
  )
}

function RevisionLine({ part, projectId }: { part: RevisionPart; projectId: string | null }) {
  const text = `Changed ${part.changed.join(', ') || 'the page'}`
  return <p className={css.outcome}>{projectId ? <Link to="/projects/$projectId" params={{ projectId }}>{text}</Link> : text}</p>
}

const LogSkeleton = () => (
  <div className={css.logSkeleton}>
    <Skeleton width="55%" height="2.5rem" radius="var(--r-xl)" />
    <Skeleton width="35%" height="0.75rem" />
    <Skeleton width="95%" />
    <Skeleton width="88%" />
    <Skeleton width="60%" />
  </div>
)
