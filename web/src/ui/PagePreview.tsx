import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cx } from '@/lib/cx'
import css from './preview.module.css'

interface FrameMessage {
  source?: string
  type?: 'ready' | 'scroll' | 'link'
  y?: number
  href?: string
}

interface PagePreviewProps {
  html: string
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
export function PagePreview({ html, title, reveal = null, toTop = 0, onLink, className }: PagePreviewProps) {
  const [frames, setFrames] = useState([{ id: 0, html }])
  const [shown, setShown] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const scroll = useRef(0)
  const latest = frames.at(-1)
  if (latest && latest.html !== html) setFrames([...frames.filter((f) => f.id === shown), { id: latest.id + 1, html }])

  const link = useRef(onLink)
  useEffect(() => {
    link.current = onLink
  })
  const frameFor = useCallback((source: MessageEventSource | null) => [...(root.current?.querySelectorAll('iframe') ?? [])].find((f) => f.contentWindow === source), [])

  useEffect(() => {
    const onMessage = (e: MessageEvent<FrameMessage>) => {
      if (e.data?.source !== 'pageflow-preview') return
      const frame = frameFor(e.source)
      if (!frame) return
      const id = Number(frame.dataset.frame)
      if (e.data.type === 'ready') {
        frame.contentWindow?.postMessage({ type: 'pf:scroll', y: scroll.current }, '*')
        setShown(id)
        setFrames((all) => all.filter((f) => f.id >= id))
      } else if (e.data.type === 'scroll' && typeof e.data.y === 'number' && frame.dataset.shown === 'true') scroll.current = e.data.y
      // Code in a template can send this too, so it only counts right after a click inside the frame.
      else if (e.data.type === 'link' && e.data.href && /^(https?:|mailto:|tel:)/i.test(e.data.href) && navigator.userActivation.isActive && document.activeElement === frame) link.current?.(e.data.href)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [frameFor])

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
      {frames.map((f) => (
        <iframe key={f.id} data-frame={f.id} data-shown={f.id === shown} title={title} sandbox="allow-scripts" srcDoc={f.html} aria-hidden={f.id !== shown || undefined} tabIndex={f.id === shown ? undefined : -1} />
      ))}
    </div>
  )
}

/** A still, scaled-down desktop view of the page. Decorative: pair it with a name. */
export function PageThumbnail({ html, className }: { html: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const size = new ResizeObserver(() => el.style.setProperty('--scale', String(el.clientWidth / 1280)))
    size.observe(el)
    const seen = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setVisible(true), { rootMargin: '200px' })
    seen.observe(el)
    return () => {
      size.disconnect()
      seen.disconnect()
    }
  }, [])
  return (
    <div ref={ref} className={cx(css.thumbnail, className)} aria-hidden inert>
      {visible && <iframe title="Page thumbnail" tabIndex={-1} sandbox="allow-scripts" srcDoc={html} />}
    </div>
  )
}
