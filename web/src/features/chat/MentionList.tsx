import type { AssetKind, SearchResult } from '@pageflow/shared'
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import css from './chatPage.module.css'

const GROUPS: [AssetKind, string][] = [['project', 'Projects'], ['form', 'Forms'], ['template', 'Templates'], ['submission', 'Responses']]
const GAP = 6
const EDGE = 8
const ENOUGH = 240

interface MentionListProps {
  id: string
  /** The composer the list sits next to. */
  anchor: RefObject<HTMLElement | null>
  options: SearchResult[]
  current: number
  note: string | null
  onActive: (index: number) => void
  onPick: (option: SearchResult) => void
}
export function MentionList({ id, anchor, options, current, note, onActive, onPick }: MentionListProps) {
  const panel = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const el = panel.current
    if (!el) return
    const view = window.visualViewport
    const place = () => {
      const a = anchor.current?.getBoundingClientRect()
      if (!a) return
      // The visual viewport leaves out the on-screen keyboard.
      const top = view?.offsetTop ?? 0
      const above = a.top - top - GAP - EDGE
      const below = top + (view?.height ?? innerHeight) - a.bottom - GAP - EDGE
      const up = below < ENOUGH && above > below
      el.style.setProperty('--room', `${Math.max(96, up ? above : below)}px`)
      el.style.left = `${a.left}px`
      el.style.width = `${a.width}px`
      el.style.top = up ? 'auto' : `${a.bottom + GAP}px`
      el.style.bottom = up ? `${innerHeight - a.top + GAP}px` : 'auto'
    }
    el.showPopover()
    place()
    const observer = new ResizeObserver(place)
    if (anchor.current) observer.observe(anchor.current)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    view?.addEventListener('resize', place)
    view?.addEventListener('scroll', place)
    return () => {
      el.hidePopover()
      observer.disconnect()
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      view?.removeEventListener('resize', place)
      view?.removeEventListener('scroll', place)
    }
  }, [anchor])

  useEffect(() => {
    void panel.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [current, options])

  return (
    // Pressing anywhere in the list must not take focus from the text box.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div ref={panel} popover="manual" className={css.mentions} onMouseDown={(e) => e.preventDefault()}>
      {note && <p role="status" className={css.mentionNote}>{note}</p>}
      {options.length > 0 && (
        <div id={`${id}-list`} role="listbox" aria-label="Mention">
          {GROUPS.map(([kind, label]) => {
            const items = options.map((option, index) => ({ option, index })).filter((o) => o.option.kind === kind)
            return (
              items.length > 0 && (
                <div key={kind} role="group" aria-labelledby={`${id}-${kind}`}>
                  <p id={`${id}-${kind}`} role="presentation" className={css.groupLabel}>{label}</p>
                  {items.map(({ option, index }) => (
                    // Keyboard use goes through the text box, as the combobox pattern expects.
                    // eslint-disable-next-line jsx-a11y/click-events-have-key-events
                    <div key={option.id} id={`${id}-${index}`} role="option" tabIndex={-1} aria-selected={index === current} className={css.mention} onPointerMove={() => onActive(index)} onClick={() => onPick(option)}>
                      <span className="truncate">{option.label}</span>
                      <span className={css.mentionHint}>{option.hint}</span>
                    </div>
                  ))}
                </div>
              )
            )
          })}
        </div>
      )}
    </div>
  )
}
