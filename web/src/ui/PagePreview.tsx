import type { PreviewSource } from '@pageflow/shared'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cx } from '@/lib/cx'
import { Button } from './Button'
import { Spinner } from './Feedback'
import css from './preview.module.css'
import { FRAME_PROPS, usePreviewFrames } from './usePreviewFrames'

interface PagePreviewProps {
  /** Memoize it when it contains files or content. */
  source: PreviewSource
  /** Names the page for assistive technology. */
  title: string
  /** Section to bring into view, for example the one being written. */
  reveal?: string | null
  /** Goes back to the top whenever this changes. */
  toTop?: number
  /** Called for links that leave the page. Without it they do nothing. */
  onLink?: (href: string) => void
  className?: string
}
/**
 * The page in a locked-down frame. A new version loads behind the current one and
 * replaces it when ready, at the same scroll position, so updates never flash.
 */
export function PagePreview({ source, title, reveal = null, toTop = 0, onLink, className }: PagePreviewProps) {
  const root = useRef<HTMLDivElement>(null)
  const scroll = useRef(0)
  const { frames, shown, problem, loaded, retry } = usePreviewFrames(source, {
    root,
    onMessage({ type, y, href }, frame) {
      if (type === 'ready') frame.contentWindow?.postMessage({ type: 'pf:scroll', y: scroll.current }, '*')
      else if (type === 'scroll' && typeof y === 'number' && frame.dataset.shown === 'true') scroll.current = y
      // Code in a template can send this too, so it only counts right after a click inside the frame.
      else if (type === 'link' && typeof href === 'string' && /^(https?:|mailto:|tel:)/i.test(href) && navigator.userActivation.isActive && document.activeElement === frame) onLink?.(href)
    },
  })

  useEffect(() => {
    if (!reveal) return
    root.current?.querySelector<HTMLIFrameElement>('iframe[data-shown="true"]')?.contentWindow?.postMessage({ type: 'pf:reveal', section: reveal }, '*')
  }, [reveal, shown])

  const top = useRef(toTop)
  useEffect(() => {
    if (top.current === toTop) return
    top.current = toTop
    scroll.current = 0
    for (const frame of root.current?.querySelectorAll('iframe') ?? []) frame.contentWindow?.postMessage({ type: 'pf:scroll', y: 0 }, '*')
  }, [toTop])

  return (
    <div ref={root} className={cx(css.preview, className)}>
      {frames.map(({ id, url }) => (
        <iframe key={id} {...FRAME_PROPS} data-frame={id} data-shown={id === shown} title={title} src={url} onLoad={() => loaded(id)} aria-hidden={id !== shown || undefined} tabIndex={id === shown ? undefined : -1} />
      ))}
      {problem ? (
        <div className={css.problem} data-over={shown !== null} role="alert">
          <p>
            <strong>{shown === null ? 'The preview didn’t load' : 'The preview isn’t up to date'}</strong> {problem}
          </p>
          <Button size="sm" onClick={retry}>Try again</Button>
        </div>
      ) : (
        shown === null && <div className={css.loading}><Spinner label="Loading the page" /></div>
      )}
    </div>
  )
}

/** A still, scaled-down desktop view of the page. Decorative: pair it with a name. */
export function PageThumbnail({ source, className }: { source: PreviewSource; className?: string | undefined }) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const size = new ResizeObserver(() => el.style.setProperty('--scale', String(el.clientWidth / 1280)))
    size.observe(el)
    // Every frame is a whole page, so those far away are dropped again.
    const seen = new IntersectionObserver((entries) => setNear(entries.at(-1)?.isIntersecting ?? false), { rootMargin: '600px' })
    seen.observe(el)
    return () => {
      size.disconnect()
      seen.disconnect()
    }
  }, [])
  return (
    <div ref={ref} className={cx(css.thumbnail, className)} aria-hidden inert>
      {near && <Still source={source} />}
    </div>
  )
}

const RETRY_MS = [5_000, 20_000, 60_000]
function Still({ source }: { source: PreviewSource }) {
  const root = useRef<HTMLDivElement>(null)
  const { frames, shown, problem, loaded, retry } = usePreviewFrames(source, { root, queued: true, onMessage: () => undefined })
  // It can't hold a button, so it tries again by itself.
  const tries = useRef(0)
  useEffect(() => {
    const pause = problem ? RETRY_MS[tries.current] : undefined
    if (pause === undefined) return
    const timer = setTimeout(() => {
      tries.current += 1
      retry()
    }, pause)
    return () => clearTimeout(timer)
  }, [problem, retry])
  return (
    <div ref={root}>
      {frames.map(({ id, url }) => (
        <iframe key={id} {...FRAME_PROPS} data-frame={id} data-shown={id === shown} title="Page thumbnail" tabIndex={-1} src={url} onLoad={() => loaded(id)} />
      ))}
      {problem && shown === null && <p className={css.missing}>The preview didn’t load</p>}
    </div>
  )
}
