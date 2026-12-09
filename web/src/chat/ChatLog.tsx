import type { AssetRef, ConfirmationPart, Message, MessagePart, RevisionPart, Run, ThreadDetail, ToolPart } from '@pageflow/shared'
import { Link } from '@tanstack/react-router'
import { ArrowDown, Check, ChevronRight, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { api } from '@/api'
import { useAction, useMe, useMembers } from '@/api/queries'
import { cx } from '@/lib/cx'
import { Button } from '@/ui/Button'
import { Notice, Spinner } from '@/ui/Feedback'
import css from './chat.module.css'
import { RichText } from './RichText'

/** Link to the screen that shows an asset. */
export function AssetLink({ asset, className, children }: { asset: AssetRef; className?: string; children?: ReactNode }) {
  const content = children ?? asset.label
  switch (asset.kind) {
    case 'project':
      return <Link to="/projects/$projectId" params={{ projectId: asset.id }} className={className}>{content}</Link>
    case 'form':
      return <Link to="/forms/$formId" params={{ formId: asset.id }} className={className}>{content}</Link>
    case 'template':
      return <Link to="/templates/$templateId" params={{ templateId: asset.id }} className={className}>{content}</Link>
    case 'submission':
      return <Link to="/responses/$submissionId" params={{ submissionId: asset.id }} className={className}>{content}</Link>
  }
}

function ToolLine({ part }: { part: ToolPart }) {
  return (
    <li className={css.tool} data-status={part.status}>
      <span className={css.toolIcon}>
        {part.status === 'running' ? <Spinner /> : part.status === 'done' ? <Check size={14} aria-label="Done" /> : <X size={14} aria-label="Failed" />}
      </span>
      <span>{part.label}</span>
      <span className={css.toolDetail}>{part.target ? <AssetLink asset={part.target}>{part.detail}</AssetLink> : part.detail}</span>
    </li>
  )
}

/** Steps stay open while working, then fold into one line. */
function ToolGroup({ parts, live }: { parts: ToolPart[]; live: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null)
  const failed = parts.some((p) => p.status === 'error')
  if (parts.length === 1 && parts[0]) return <ul className={css.tools}><ToolLine part={parts[0]} /></ul>
  return (
    <details className={css.toolGroup} open={open ?? (live || failed)} onToggle={(e) => { const next = e.currentTarget.open; if (next !== (open ?? (live || failed))) setOpen(next) }}>
      <summary>
        <ChevronRight size={14} aria-hidden />
        {live ? 'Working' : `${parts.length} steps`}
      </summary>
      <ul className={css.tools}>{parts.map((p) => <ToolLine key={p.id} part={p} />)}</ul>
    </details>
  )
}

type Grouped = Exclude<MessagePart, ToolPart> | { type: 'tools'; parts: ToolPart[] }
const group = (parts: MessagePart[]) =>
  parts.reduce<Grouped[]>((out, part) => {
    const last = out.at(-1)
    if (part.type !== 'tool') out.push(part)
    else if (last?.type === 'tools') last.parts.push(part)
    else out.push({ type: 'tools', parts: [part] })
    return out
  }, [])

export interface PartRenderers {
  renderConfirmation?: (part: ConfirmationPart) => ReactNode
  renderRevision?: (part: RevisionPart) => ReactNode
}
interface MessageViewProps extends PartRenderers {
  message: Message
  live: boolean
  authorName: string | null
}
function MessageView({ message, live, authorName, renderConfirmation, renderRevision }: MessageViewProps) {
  if (message.role === 'user')
    return (
      <article className={css.user} aria-label={authorName ?? 'You'}>
        {authorName && <p className={css.author}>{authorName}</p>}
        <div className={css.bubble}>{message.parts.map((p, i) => p.type === 'text' && <MentionText key={i} text={p.text} refs={message.refs} />)}</div>
      </article>
    )
  const groups = group(message.parts)
  return (
    <article className={css.assistant} aria-label="Pageflow" aria-busy={live}>
      {groups.map((part, i) => {
        if (part.type === 'tools') return <ToolGroup key={i} parts={part.parts} live={live && i === groups.length - 1} />
        if (part.type === 'text') return <div key={i} className={css.prose}><RichText text={part.text} /></div>
        if (part.type === 'confirmation') return <div key={i}>{renderConfirmation?.(part)}</div>
        return <div key={i}>{renderRevision?.(part)}</div>
      })}
    </article>
  )
}

function MentionText({ text, refs }: { text: string; refs: AssetRef[] }) {
  let rest: (string | ReactElement)[] = [text]
  // Longest first, so a name inside a longer name doesn't split it.
  for (const ref of refs.toSorted((a, b) => b.label.length - a.label.length))
    rest = rest.flatMap((piece, n) =>
      typeof piece !== 'string' ? [piece] : piece.split(`@${ref.label}`).flatMap((s, i) => (i === 0 ? [s] : [<AssetLink key={`${ref.id}-${n}-${i}`} asset={ref} className={css.mention} />, s])),
    )
  return <p>{rest}</p>
}

function RunNotice({ run }: { run: Run }) {
  // Every reply is queued for a moment. Only a real wait is worth mentioning.
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), 1500)
    return () => clearTimeout(timer)
  }, [])
  const retry = useAction(api.threads.continueRun)
  if (run.status === 'queued' && waited) return <p className={css.working}><Spinner /> Waiting for other work to finish</p>
  if (run.status === 'queued' || run.status === 'running') return <p className={css.working}><Spinner /> {run.progress?.label ?? 'Thinking'}</p>
  if (run.status === 'stopped') return <p className={css.working}>Stopped.</p>
  if (run.status !== 'interrupted' && run.status !== 'failed') return null
  return (
    <Notice
      tone={run.status === 'failed' ? 'danger' : 'warning'}
      action={<Button size="sm" loading={retry.isPending} onClick={() => retry.mutate(run.id)}>{run.status === 'failed' ? 'Try again' : 'Continue'}</Button>}
    >
      {run.status === 'failed' ? (run.error?.message ?? 'Something went wrong.') : 'This was interrupted. Everything already done is saved.'}
    </Notice>
  )
}

interface ChatLogProps extends PartRenderers {
  thread: ThreadDetail
  className?: string
}
/** Scrollable conversation that follows new text until the reader scrolls up. */
export function ChatLog({ thread, className, ...renderers }: ChatLogProps) {
  const me = useMe().data
  const members = useMembers().data
  const box = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [away, setAway] = useState(false)
  const toEnd = useCallback((behavior: ScrollBehavior = 'instant') => box.current?.scrollTo({ top: box.current.scrollHeight, behavior }), [])

  useLayoutEffect(() => {
    if (following.current) toEnd()
  }, [thread, toEnd])
  useEffect(() => {
    const el = box.current
    if (!el) return
    const observer = new ResizeObserver(() => following.current && toEnd())
    observer.observe(el)
    return () => observer.disconnect()
  }, [toEnd])
  const lastUserId = thread.messages.findLast((m) => m.role === 'user')?.id
  useEffect(() => {
    following.current = true
    toEnd()
  }, [lastUserId, toEnd])

  const run = thread.activeRun ?? thread.lastRun
  return (
    <div className={cx(css.logWrap, className)}>
      {/* Focusable so the conversation can be scrolled from the keyboard. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <div ref={box} className={css.log} role="log" aria-live="off" aria-label="Conversation" tabIndex={0} onScroll={(e) => {
        const el = e.currentTarget
        const near = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        following.current = near
        setAway(!near)
      }}>
        <div className={css.logInner}>
          {thread.messages.map((m) => (
            <MessageView
              key={m.id}
              message={m}
              live={thread.activeRun?.status === 'running' && m.runId === thread.activeRun.id}
              authorName={m.authorId && m.authorId !== me?.id ? (members?.find((u) => u.id === m.authorId)?.name ?? 'Former member') : null}
              {...renderers}
            />
          ))}
          {run && <RunNotice key={run.id} run={run} />}
        </div>
      </div>
      <p className="sr-only" role="status">{run?.status === 'running' ? 'Pageflow is working' : run?.status === 'waiting' ? 'Pageflow needs your confirmation' : run?.status === 'done' ? 'Reply finished' : ''}</p>
      {away && (
        <Button size="sm" className={css.jump} icon={<ArrowDown size={14} aria-hidden />} onClick={() => { following.current = true; toEnd('smooth') }}>
          Latest
        </Button>
      )}
    </div>
  )
}
