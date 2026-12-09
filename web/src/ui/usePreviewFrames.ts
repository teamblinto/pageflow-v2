import { ApiError, type PreviewSource } from '@pageflow/shared'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from 'react'
import { pageKey, previewUrl, takeTurn } from './previewLinks'

/** From the script that `renderPage` adds. Template code can send the same, so nothing here is trusted. */
export interface FrameMessage {
  source?: string
  type?: 'ready' | 'scroll' | 'link'
  y?: number
  href?: string
}
export interface Frame {
  id: number
  url: string
}

const LOAD_MS = 25_000
/** A page reports right after loading. An error page never does. */
const REPORT_MS = 1500
/** A page that is nearly there may finish, or quick changes would keep showing nothing new. */
const GRACE_MS = 1500

interface Options {
  root: RefObject<HTMLElement | null>
  /** One of many: waits for its turn. */
  queued?: boolean
  onMessage: (message: FrameMessage, frame: HTMLIFrameElement) => void
}

/**
 * Loads the page that `source` describes in a new frame behind the current one, which is dropped
 * when the new one reports that it's ready. Memoize a `source` that contains files or content.
 */
export function usePreviewFrames(source: PreviewSource, { root, queued = false, onMessage }: Options) {
  const key = useMemo(() => pageKey(source), [source])
  const [frames, setFrames] = useState<Frame[]>([])
  const [shown, setShown] = useState<number | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const lastId = useRef(0)
  const last = useRef<Promise<void>>(Promise.resolve())
  /** The frame being loaded. */
  const pending = useRef<{ id: number; end: (ready: boolean) => void; timer: ReturnType<typeof setTimeout> } | null>(null)

  /** Resolves true when the page is on screen. */
  const show = useCallback(
    (url: string) =>
      new Promise<boolean>((resolve) => {
        pending.current?.end(false)
        const id = ++lastId.current
        const end = (ready: boolean) => {
          if (pending.current?.id !== id) return
          clearTimeout(pending.current.timer)
          pending.current = null
          setFrames((all) => all.filter((f) => (ready ? f.id === id : f.id !== id)))
          if (ready) setShown(id)
          resolve(ready)
        }
        pending.current = { id, end, timer: setTimeout(() => end(false), LOAD_MS) }
        setFrames((all) => [...all, { id, url }])
      }),
    [],
  )
  /** For `onLoad`, which also happens when the browser shows an error instead of the page. */
  const loaded = (id: number) => {
    const now = pending.current
    if (now?.id !== id) return
    clearTimeout(now.timer)
    now.timer = setTimeout(() => now.end(false), REPORT_MS)
  }

  const load = useEffectEvent(async (isOld: () => boolean) => {
    const done = queued ? await takeTurn() : null
    try {
      // An address can expire or be pushed out before it's used, so the second try gets a new one.
      for (const fresh of [false, true]) {
        if (isOld()) return
        const url = await previewUrl(source, fresh)
        if (isOld()) return
        if (await show(url)) return setProblem(null)
      }
      if (!isOld()) setProblem('The page didn’t finish loading.')
    } catch (e) {
      if (!isOld()) setProblem(e instanceof ApiError ? e.message : 'Something went wrong.')
    } finally {
      done?.()
    }
  })
  useEffect(() => {
    let old = false
    // A request that hangs must not hold up the next page.
    const before = Promise.race([last.current, new Promise<void>((resolve) => setTimeout(resolve, GRACE_MS))])
    last.current = before.then(() => (old ? undefined : load(() => old)))
    return () => {
      old = true
      const abandoned = pending.current
      if (abandoned) setTimeout(() => abandoned.end(false), GRACE_MS)
    }
  }, [key, attempt])

  const receive = useEffectEvent((e: MessageEvent<FrameMessage | null>) => {
    if (e.data?.source !== 'pageflow-preview') return
    // A sandboxed page has the origin “null”, like any other one, so its window is what identifies it.
    const frame = [...(root.current?.querySelectorAll('iframe') ?? [])].find((f) => f.contentWindow === e.source)
    if (!frame) return
    onMessage(e.data, frame)
    if (e.data.type === 'ready' && pending.current?.id === Number(frame.dataset.frame)) pending.current.end(true)
  })
  useEffect(() => {
    const listener = (e: MessageEvent<FrameMessage | null>) => receive(e)
    window.addEventListener('message', listener)
    return () => window.removeEventListener('message', listener)
  }, [])

  const retry = useCallback(() => {
    setProblem(null)
    setAttempt((n) => n + 1)
  }, [])
  useEffect(() => {
    if (!problem) return
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [problem, retry])
  return { frames, shown, problem, loaded, retry }
}

/** What every preview frame has in common. No same-origin: the page can't reach the app or anyone's data. */
export const FRAME_PROPS = { sandbox: 'allow-scripts', referrerPolicy: 'no-referrer' } as const
