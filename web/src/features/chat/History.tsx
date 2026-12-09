import type { ThreadSummary } from '@pageflow/shared'
import { Link, useNavigate } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useThreads } from '@/api/queries'
import { Button } from '@/ui/Button'
import { Skeleton, Spinner, Status } from '@/ui/Feedback'
import { SearchInput } from '@/ui/Field'
import css from './chatPage.module.css'
import { groupByRecency } from './recency'
import { ThreadMenu } from './ThreadMenu'

/** Beyond this, typing is faster than scanning. */
const MANY = 15

interface HistoryProps {
  currentId: string | null
  /** Closes the drawer around the list. */
  onNavigate?: () => void
}
export function History({ currentId, onNavigate }: HistoryProps) {
  const threads = useThreads()
  const navigate = useNavigate()
  const newChat = useRef<HTMLAnchorElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [filter, setFilter] = useState('')
  const loaded = threads.data !== undefined
  const all = threads.data ?? []
  const words = all.length > MANY ? filter.trim().toLowerCase() : ''
  const shown = all.filter((t) => t.title.toLowerCase().includes(words))

  useEffect(() => {
    void list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
  }, [loaded])

  const onDeleted = (threadId: string) => {
    if (threadId === currentId) {
      onNavigate?.()
      void navigate({ to: '/chat', replace: true })
    } else newChat.current?.focus()
  }
  return (
    <nav aria-label="Chats" className={css.history}>
      <Link ref={newChat} to="/chat" activeOptions={{ exact: true }} className={css.newChat} onClick={onNavigate}>
        <Plus size={16} aria-hidden /> New chat
      </Link>
      {all.length > MANY && <SearchInput label="Search chats" value={filter} onChange={setFilter} />}
      <div ref={list} className={css.threads}>
        {!loaded && !threads.error && (
          <div role="status" className={css.threadsLoading}>
            <span className="sr-only">Loading chats</span>
            {['70%', '85%', '55%', '75%'].map((width) => <Skeleton key={width} width={width} height="0.75rem" />)}
          </div>
        )}
        {!loaded && threads.error && (
          <div role="alert" className={css.threadsNote}>
            <p>Your chats didn’t load.</p>
            <Button size="sm" onClick={() => void threads.refetch()}>Try again</Button>
          </div>
        )}
        {loaded && shown.length === 0 && <p role="status" className={css.threadsNote}>{words ? `No chats match “${filter.trim()}”` : 'Your chats will appear here.'}</p>}
        {groupByRecency(shown).map((group) => (
          <ThreadGroup key={group.label} {...group} currentId={currentId} onNavigate={onNavigate} onDeleted={onDeleted} />
        ))}
      </div>
    </nav>
  )
}

interface ThreadGroupProps {
  label: string
  threads: ThreadSummary[]
  currentId: string | null
  onNavigate: (() => void) | undefined
  onDeleted: (threadId: string) => void
}
function ThreadGroup({ label, threads, currentId, onNavigate, onDeleted }: ThreadGroupProps) {
  const id = useId()
  return (
    <div>
      <p id={id} className={css.groupLabel}>{label}</p>
      <ul aria-labelledby={id}>
        {threads.map((thread) => (
          <li key={thread.id} className={css.thread} data-current={thread.id === currentId}>
            <Link to="/chat/$threadId" params={{ threadId: thread.id }} onClick={onNavigate}>
              <span className="truncate" title={thread.title}>{thread.title}</span>
              {thread.activeRun?.status === 'waiting' && <Status tone="accent">Waiting</Status>}
              {thread.activeRun && thread.activeRun.status !== 'waiting' && <><Spinner /><span className="sr-only">Working</span></>}
            </Link>
            <ThreadMenu thread={thread} className={css.threadMenu} onDeleted={() => onDeleted(thread.id)} />
          </li>
        ))}
      </ul>
    </div>
  )
}
