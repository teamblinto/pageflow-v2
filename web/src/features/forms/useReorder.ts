import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'

interface Drag {
  id: string
  /** The gap it would land in: 0 is above the first item. */
  gap: number
}
const EDGE = 72

/** Pointer dragging for a vertical list. Keyboard users have the move buttons. */
export function useReorder(list: RefObject<HTMLElement | null>, onDrop: (id: string, gap: number) => void) {
  const [drag, setDrag] = useState<Drag | null>(null)
  const y = useRef(0)
  const dragging = drag !== null

  useEffect(() => {
    if (!dragging) return
    const scroller = list.current?.closest('main')
    let frame = 0
    const step = () => {
      frame = requestAnimationFrame(step)
      const box = scroller?.getBoundingClientRect()
      if (scroller && box) {
        const speed = y.current < box.top + EDGE ? y.current - box.top - EDGE : Math.max(0, y.current - box.bottom + EDGE)
        if (speed) scroller.scrollTop += speed / 5
      }
      const items = [...(list.current?.querySelectorAll('[data-question]') ?? [])]
      const gap = items.filter((item) => {
        const { top, height } = item.getBoundingClientRect()
        return top + height / 2 < y.current
      }).length
      setDrag((d) => (d && d.gap !== gap ? { ...d, gap } : d))
    }
    frame = requestAnimationFrame(step)
    const cancel = (e: KeyboardEvent) => e.key === 'Escape' && setDrag(null)
    window.addEventListener('keydown', cancel)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('keydown', cancel)
    }
  }, [dragging, list])

  const handle = (id: string, index: number) => ({
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      y.current = e.clientY
      setDrag({ id, gap: index })
    },
    onPointerMove: (e: PointerEvent) => {
      y.current = e.clientY
    },
    onPointerUp: () => {
      if (drag) onDrop(drag.id, drag.gap)
      setDrag(null)
    },
    onPointerCancel: () => setDrag(null),
  })
  return { drag, handle }
}
