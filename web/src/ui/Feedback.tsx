import type { ApiError } from '@pageflow/shared'
import type { UseQueryResult } from '@tanstack/react-query'
import { Check, Copy } from 'lucide-react'
import { use, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { cx } from '@/lib/cx'
import { formatDateTime, initials, timeAgo } from '@/lib/format'
import { Button } from './Button'
import { Deleted, InHidden } from './deleted'
import css from './display.module.css'

export const Spinner = ({ label }: { label?: string }) => (
  <span className={css.spinner} role={label ? 'status' : undefined}>
    {label && <span className="sr-only">{label}</span>}
  </span>
)

interface SkeletonProps {
  width?: CSSProperties['width']
  height?: CSSProperties['height']
  radius?: CSSProperties['borderRadius']
  className?: string
}
/** Placeholder block. Shape skeletons like the content they replace. */
export const Skeleton = ({ width = '100%', height = '1rem', radius, className }: SkeletonProps) => (
  <span aria-hidden className={cx(css.skeleton, className)} style={{ width, height, borderRadius: radius }} />
)

interface EmptyProps {
  icon?: ReactNode
  title: string
  children?: ReactNode
  action?: ReactNode
  className?: string
}
export const EmptyState = ({ icon, title, children, action, className }: EmptyProps) => (
  <div className={cx(css.empty, className)}>
    {icon}
    <h2>{title}</h2>
    {children && <p>{children}</p>}
    {action && <div className={css.emptyAction}>{action}</div>}
  </div>
)

interface ErrorProps {
  error: ApiError | null
  onRetry?: () => void
  title?: string
  action?: ReactNode
}
export function ErrorState({ error, onRetry, title, action }: ErrorProps) {
  const deleted = use(Deleted)
  if (deleted)
    return (
      <div className={css.empty} role="alert">
        <h2>This was deleted</h2>
        <p>Someone deleted it while you had it open, so nothing more can be saved. Text you typed is still here to copy.</p>
        <div className={css.emptyAction}>
          {action}
          <Button variant={action ? 'ghost' : 'secondary'} onClick={deleted.showAnyway}>Show what was open</Button>
        </div>
      </div>
    )
  return (
    <div className={css.empty} role="alert">
      <h2>{title ?? (error?.code === 'not_found' ? 'Nothing here' : 'This didn’t load')}</h2>
      <p>{error?.message ?? 'Something went wrong.'}</p>
      <div className={css.emptyAction}>{action ?? (onRetry && error?.code !== 'not_found' && <Button onClick={onRetry}>Try again</Button>)}</div>
    </div>
  )
}

interface LoadedProps<T> {
  query: UseQueryResult<T, ApiError>
  loading: ReactNode
  /** Replaces the default error view. For whole screens: when theirs is deleted, what was typed there is kept behind this. */
  error?: (error: ApiError) => ReactNode
  children: (data: T) => ReactNode
}
/** Chooses between loading, error and content. Keeps showing data when a refetch fails, unless it was deleted. */
export function Loaded<T>({ query, loading, error, children }: LoadedProps<T>) {
  const deleted = query.error?.code === 'not_found' ? query.error : null
  if (query.data !== undefined && error) return <Screen deleted={deleted && error(deleted)}>{children(query.data)}</Screen>
  if (query.data !== undefined && !deleted) return children(query.data)
  if (query.error) return error ? error(query.error) : <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  return (
    <div aria-busy="true" role="status">
      <span className="sr-only">Loading</span>
      {loading}
    </div>
  )
}

/** Hides a deleted screen instead of removing it, so unsaved text isn't lost and comes back if the item is restored. */
function Screen({ deleted, children }: { deleted: ReactNode; children: ReactNode }) {
  const [shown, setShown] = useState(false)
  if (!deleted && shown) setShown(false)
  const hidden = Boolean(deleted) && !shown
  return (
    <>
      {hidden && <Deleted value={{ showAnyway: () => setShown(true) }}>{deleted}</Deleted>}
      {shown && <p className={css.deletedBar} role="status">This was deleted. Copy what you need: nothing here can be saved.</p>}
      <div key="content" className={css.screen} hidden={hidden}>
        <InHidden value={hidden}>{children}</InHidden>
      </div>
    </>
  )
}

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
/** A dot and a word. The word carries the meaning. */
export const Status = ({ tone = 'neutral', children, pulse }: { tone?: Tone; children: ReactNode; pulse?: boolean }) => (
  <span className={cx(css.status, css[tone], pulse && css.pulse)}>{children}</span>
)

export const Avatar = ({ name, size = 28 }: { name: string; size?: number }) => (
  <span className={css.avatar} style={{ width: size, height: size, fontSize: size * 0.39 }} aria-hidden>
    {initials(name)}
  </span>
)

export const Kbd = ({ children }: { children: ReactNode }) => <kbd className={css.kbd}>{children}</kbd>

/** Relative time that stays current, with the exact time on hover. */
export function Time({ iso }: { iso: string }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000)
    return () => clearInterval(timer)
  }, [])
  return (
    <time dateTime={iso} title={formatDateTime(iso)}>
      {timeAgo(iso)}
    </time>
  )
}

interface CopyProps {
  value: string
  label?: string
  size?: 'sm' | 'md'
  variant?: 'primary' | 'secondary' | 'ghost'
}
export function CopyButton({ value, label = 'Copy link', size = 'sm', variant = 'secondary' }: CopyProps) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <Button
      size={size}
      variant={variant}
      icon={copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
      onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true))}
    >
      <span aria-live="polite">{copied ? 'Copied' : label}</span>
    </Button>
  )
}

/** Inline message inside a page or dialog. */
export const Notice = ({ tone = 'neutral', children, action }: { tone?: 'neutral' | 'warning' | 'danger'; children: ReactNode; action?: ReactNode }) => (
  <div className={cx(css.notice, css[`notice-${tone}`])} role={tone === 'danger' ? 'alert' : undefined}>
    <div>{children}</div>
    {action}
  </div>
)
