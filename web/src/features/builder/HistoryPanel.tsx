import type { ApiError, ProjectRevision } from '@pageflow/shared'
import type { UseQueryResult } from '@tanstack/react-query'
import { ChevronRight, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useMembers, usePageLink } from '@/api/queries'
import { plural } from '@/lib/format'
import { IconButton } from '@/ui/Button'
import { EmptyState, Loaded, Skeleton, Status, Time } from '@/ui/Feedback'
import css from './builder.module.css'
import { groupRevisions } from './history'

interface HistoryPanelProps {
  projectId: string
  query: UseQueryResult<ProjectRevision[], ApiError>
  currentRev: number
  viewing: number | null
  onView: (rev: number | null) => void
  onClose: () => void
}
/** Every saved version. Choosing one shows it on the stage; nothing changes until it is restored. */
export function HistoryPanel({ projectId, query, currentRev, viewing, onView, onClose }: HistoryPanelProps) {
  const members = useMembers().data
  const liveRev = usePageLink(projectId).data?.live?.rev
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])
  const nameOf = (id: string) => members?.find((m) => m.id === id)?.name ?? 'Former member'
  const selected = viewing ?? currentRev

  return (
    <section className={css.history} aria-labelledby="history-title">
      <header>
        <h2 id="history-title" ref={heading} tabIndex={-1}>History</h2>
        <IconButton label="Close history" size="sm" onClick={onClose}><X size={18} aria-hidden /></IconButton>
      </header>
      <Loaded query={query} loading={<div className={css.historySkeleton}>{[0, 1, 2, 3].map((i) => <Skeleton key={i} height="3rem" />)}</div>}>
        {(revisions) =>
          revisions.length === 0 ? (
            <EmptyState title="No versions yet">Each change to the page is kept here, so you can always go back.</EmptyState>
          ) : (
            <ol className={css.versions}>
              {groupRevisions(revisions).map(({ title, latest, steps }) => (
                <li key={latest.rev}>
                  <button type="button" className={css.version} aria-current={selected === latest.rev || undefined} onClick={() => onView(latest.rev === currentRev ? null : latest.rev)}>
                    <span className={css.versionTitle}>{title}</span>
                    <span className={css.versionMeta}>
                      {latest.author.type === 'ai' ? `AI, asked by ${nameOf(latest.author.userId)}` : nameOf(latest.author.userId)}, <Time iso={latest.createdAt} />
                    </span>
                    {(latest.rev === currentRev || steps.some((s) => s.rev === liveRev || s.published)) && (
                      <span className={css.versionMarks}>
                        {latest.rev === currentRev && <Status tone="accent">Current</Status>}
                        {steps.some((s) => s.rev === liveRev) ? <Status tone="success">Live</Status> : steps.some((s) => s.published) && <Status>Published before</Status>}
                      </span>
                    )}
                  </button>
                  {steps.length > 1 && (
                    <details className={css.steps} open={steps.some((s) => s.rev === viewing && s !== latest) || undefined}>
                      <summary><ChevronRight size={14} aria-hidden />{plural(steps.length, 'step')}<span className="sr-only"> in {title}</span></summary>
                      <ol>
                        {steps.map((step) => (
                          <li key={step.rev}>
                            <button type="button" aria-current={selected === step.rev || undefined} onClick={() => onView(step.rev === currentRev ? null : step.rev)}>
                              <span className="truncate">{step.summary}</span>
                            </button>
                          </li>
                        ))}
                      </ol>
                    </details>
                  )}
                </li>
              ))}
            </ol>
          )
        }
      </Loaded>
    </section>
  )
}
