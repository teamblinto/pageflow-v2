import type { ApiError, ProjectDetail, ProjectRevision, RevisionPart, ThreadDetail } from '@pageflow/shared'
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '@/api'
import { keys, useAction, useModels } from '@/api/queries'
import { ChatLog } from '@/chat/ChatLog'
import { AiNotice, useRunProblem, type AiProblem } from '@/chat/aiProblem'
import { Composer, ModelMenu, usableModel } from '@/chat/Composer'
import { plural } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Loaded, Notice, Skeleton } from '@/ui/Feedback'
import css from './builder.module.css'
import { beforeRequest } from './history'

interface ChatPanelProps {
  project: ProjectDetail
  thread: UseQueryResult<ThreadDetail, ApiError>
  revisions: ProjectRevision[]
  block: AiProblem | null
  /** The run is still going. */
  busy: boolean
  sending: boolean
  viewing: number | null
  onSend: (text: string, modelId: string) => Promise<boolean>
  onView: (rev: number) => void
  onUndo: (toRev: number) => void
  undoing: boolean
}
export function ChatPanel({ project, thread, revisions, block, busy, sending, viewing, onSend, onView, onUndo, undoing }: ChatPanelProps) {
  const [text, setText] = useState('')
  const [modelId, setModelId] = useState('')
  const models = useModels().data
  const model = usableModel(models, modelId)?.id ?? modelId
  const client = useQueryClient()
  const stop = useAction(api.threads.stop, { onSuccess: () => void client.invalidateQueries({ queryKey: keys.project(project.id) }) })
  const resume = useAction(api.threads.continueRun)
  const run = thread.data?.activeRun

  const send = async (message: string) => {
    if (await onSend(message, model)) setText((now) => (now === message ? '' : now))
  }
  const revision = (part: RevisionPart) => {
    const current = part.rev === project.rev
    const undoTo = current ? beforeRequest(revisions, part.rev) : null
    const known = revisions.some((r) => r.rev === part.rev)
    return (
      <p className={css.revision}>
        <span>Updated {part.changed.length > 3 ? plural(part.changed.length, 'section') : part.changed.join(', ') || 'the page'}</span>
        {known && <Button size="sm" variant="ghost" aria-pressed={viewing === part.rev} className={current ? css.narrowOnly : undefined} onClick={() => onView(part.rev)}>View</Button>}
        {undoTo !== null && !busy && <Button size="sm" variant="ghost" loading={undoing} onClick={() => onUndo(undoTo)}>Undo</Button>}
      </p>
    )
  }
  const short = (thread.data?.messages.filter((m) => m.role === 'user').length ?? 0) < 2
  const ideas = suggestions(project)
  const last = thread.data?.lastRun
  // A stopped change is finished with. A stopped first build leaves a page half written.
  const cantContinue = useRunProblem(last) !== null
  const halfBuilt = !busy && !cantContinue && last?.kind === 'build' && last.status === 'stopped' && (project.status !== 'ready' || !project.content) ? last : null
  return (
    <>
      <h2 className="sr-only">Chat</h2>
      <Loaded query={thread} loading={<LogSkeleton />}>
        {(data) =>
          data.messages.length === 0 && !data.lastRun ? (
            <div className={css.noMessages}>
              <p>Describe a change in your own words. Pageflow edits the content and keeps the template as it is.</p>
            </div>
          ) : (
            <ChatLog thread={data} renderRevision={revision} className={css.chatLog} />
          )
        }
      </Loaded>
      <div className={css.composerArea}>
        {block && <AiNotice problem={block}>You can still edit everything under Content.</AiNotice>}
        {halfBuilt && (
          <Notice action={<Button size="sm" loading={resume.isPending} onClick={() => resume.mutate(halfBuilt.id)}>Continue</Button>}>The page was stopped before it was finished.</Notice>
        )}
        {!block && !busy && !sending && short && text === '' && project.status === 'ready' && ideas.length > 0 && (
          <ul className={css.ideas} aria-label="Suggestions">
            {ideas.map((idea) => (
              <li key={idea}>
                <Button size="sm" onClick={() => void send(idea)}>{idea}</Button>
              </li>
            ))}
          </ul>
        )}
        <Composer
          label="Ask for a change"
          placeholder={busy ? 'Write the next change while this one finishes' : 'Ask for a change'}
          value={text}
          onChange={setText}
          onSubmit={() => void send(text.trim())}
          sending={sending}
          onStop={run ? () => stop.mutate(run.id) : undefined}
          disabled={block !== null || !thread.data}
        >
          <ModelMenu value={modelId} onChange={setModelId} />
        </Composer>
      </div>
    </>
  )
}

/** Only what this template can do right now. */
function suggestions({ templateVersion, content }: ProjectDetail): string[] {
  const manifest = templateVersion?.manifest
  if (!manifest || !content) return []
  const optional = manifest.sections.find((s) => s.optional && !content.hiddenSections.includes(s.key))
  return [
    ...(manifest.slots.some((s) => s.key === 'hero.title') ? ['Make the headline shorter'] : []),
    ...(manifest.variables.some((v) => v.type === 'color' && v.options.length > 1) ? ['Try another brand colour'] : []),
    ...(optional ? [`Hide “${optional.label}”`] : []),
  ]
}

const LogSkeleton = () => (
  <div className={css.logSkeleton}>
    <Skeleton width="70%" height="3.5rem" radius="var(--r-xl)" />
    <Skeleton width="30%" />
    <Skeleton width="95%" />
    <Skeleton width="80%" />
  </div>
)
