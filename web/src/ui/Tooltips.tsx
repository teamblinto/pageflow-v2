import { useEffect, useRef } from 'react'
import css from './overlays.module.css'

/**
 * One tooltip for every element with `data-tip`. It repeats an accessible name
 * that is already there, so it is hidden from assistive technology.
 */
export function Tooltips() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const tip = ref.current
    if (!tip) return
    let timer = 0
    const hide = () => {
      clearTimeout(timer)
      if (tip.matches(':popover-open')) tip.hidePopover()
    }
    const show = (target: EventTarget | null, delay: number) => {
      const el = target instanceof Element ? target.closest<HTMLElement>('[data-tip]') : null
      hide()
      if (!el || el.getAttribute('aria-expanded') === 'true') return
      timer = window.setTimeout(() => {
        if (!el.isConnected) return
        tip.textContent = el.dataset.tip ?? ''
        tip.showPopover()
        const r = el.getBoundingClientRect()
        const below = r.bottom + 6 + tip.offsetHeight < innerHeight
        tip.style.top = `${below ? r.bottom + 6 : r.top - tip.offsetHeight - 6}px`
        tip.style.left = `${Math.min(Math.max(8, r.left + r.width / 2 - tip.offsetWidth / 2), innerWidth - tip.offsetWidth - 8)}px`
      }, delay)
    }
    const over = (e: PointerEvent) => e.pointerType === 'mouse' && show(e.target, 450)
    const focus = (e: FocusEvent) => e.target instanceof Element && e.target.matches(':focus-visible') && show(e.target, 100)
    const key = (e: KeyboardEvent) => e.key === 'Escape' && hide()
    document.addEventListener('pointerover', over)
    document.addEventListener('focusin', focus)
    document.addEventListener('focusout', hide)
    document.addEventListener('pointerdown', hide)
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', hide, true)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerover', over)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('focusout', hide)
      document.removeEventListener('pointerdown', hide)
      document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', hide, true)
    }
  }, [])
  return <div ref={ref} popover="manual" aria-hidden className={css.tooltip} />
}
