import { useLayoutEffect, type RefObject } from 'react'

export type Align = 'start' | 'end'
const GAP = 6
const EDGE = 8

/** Keeps an open popover next to its anchor and inside the viewport. */
export function useFloating(anchor: RefObject<HTMLElement | null>, panel: RefObject<HTMLElement | null>, open: boolean, align: Align): void {
  useLayoutEffect(() => {
    if (!open) return
    let up = false
    const place = () => {
      const a = anchor.current?.getBoundingClientRect()
      // Writing styles to a ref's element is the point of this hook.
      // eslint-disable-next-line react-hooks/immutability
      const el = panel.current
      if (!a || !el) return
      const { innerWidth: vw, innerHeight: vh } = window
      const below = vh - a.bottom - GAP - EDGE
      const above = a.top - GAP - EDGE
      const height = el.scrollHeight
      // Doesn't change sides when a search makes it shorter.
      up = (up || height > below) && above > below
      const left = align === 'start' ? a.left : a.right - el.offsetWidth
      el.style.maxHeight = `${Math.max(120, up ? above : below)}px`
      el.style.left = `${Math.min(Math.max(EDGE, left), Math.max(EDGE, vw - el.offsetWidth - EDGE))}px`
      el.style.top = up ? 'auto' : `${a.bottom + GAP}px`
      el.style.bottom = up ? `${vh - a.top + GAP}px` : 'auto'
    }
    place()
    const observer = new ResizeObserver(place)
    if (panel.current) observer.observe(panel.current)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor, panel, open, align])
}
