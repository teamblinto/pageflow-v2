import { useCallback, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref, type ToggleEvent } from 'react'
import { cx } from '@/lib/cx'
import css from './overlays.module.css'
import { useFloating, type Align } from './useFloating'

export interface TriggerProps {
  ref: Ref<HTMLButtonElement>
  'aria-expanded': boolean
  'aria-controls': string
  'aria-haspopup': 'menu' | 'dialog'
  onClick: () => void
}

/** Top-layer panel next to its trigger. The browser handles Escape and outside clicks. */
export function usePopover(align: Align, haspopup: 'menu' | 'dialog') {
  const id = useId()
  const anchor = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const closedAt = useRef(0)
  useFloating(anchor, panel, open, align)
  const close = useCallback((returnFocus = true) => {
    panel.current?.hidePopover()
    if (returnFocus) anchor.current?.focus()
  }, [])
  const show = useCallback(() => {
    // Clicking the trigger of an open popover first light-dismisses it; don't reopen.
    if (performance.now() - closedAt.current > 150) panel.current?.showPopover()
  }, [])
  const trigger: TriggerProps = {
    ref: anchor,
    'aria-expanded': open,
    'aria-controls': id,
    'aria-haspopup': haspopup,
    onClick: () => (open ? close() : show()),
  }
  const panelProps = {
    ref: panel,
    id,
    popover: 'auto' as const,
    onToggle: (e: ToggleEvent<HTMLDivElement>) => {
      const next = e.newState === 'open'
      if (!next) closedAt.current = performance.now()
      setOpen(next)
    },
  }
  return { open, show, close, trigger, panelProps, panel }
}

interface PopoverProps {
  label: string
  trigger: (props: TriggerProps) => ReactNode
  align?: Align
  className?: string
  children: (close: () => void) => ReactNode
}
/** Small non-modal panel with controls. For lists of actions use `Menu`. */
export function Popover({ label, trigger, align = 'end', className, children }: PopoverProps) {
  const pop = usePopover(align, 'dialog')
  return (
    <>
      {trigger(pop.trigger)}
      <div {...pop.panelProps} role="dialog" aria-label={label} className={cx(css.floating, css.popover, className)}>
        {pop.open && children(pop.close)}
      </div>
    </>
  )
}

export type MenuItem =
  | 'separator'
  | {
      label: string
      hint?: string
      icon?: ReactNode
      onSelect: () => void
      danger?: boolean
      disabled?: boolean
      /** Shows a check mark; the menu then acts as a single choice. */
      selected?: boolean
    }
interface MenuProps {
  label: string
  trigger: (props: TriggerProps) => ReactNode
  items: MenuItem[]
  align?: Align
  header?: ReactNode
}
export function Menu({ label, trigger, items, align = 'end', header }: MenuProps) {
  const pop = usePopover(align, 'menu')
  const typed = useRef({ text: '', at: 0 })
  const buttons = () => [...(pop.panel.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])]

  const onKeyDown = (e: KeyboardEvent) => {
    const all = buttons()
    const index = all.indexOf(document.activeElement as HTMLElement)
    const go = (to: number) => {
      e.preventDefault()
      all[(to + all.length) % all.length]?.focus()
    }
    if (e.key === 'ArrowDown') go(index + 1)
    else if (e.key === 'ArrowUp') go(index < 0 ? -1 : index - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (e.key === 'Tab') pop.close()
    else if (e.key.length === 1 && e.key !== ' ') {
      const now = performance.now()
      typed.current = { text: now - typed.current.at < 600 ? typed.current.text + e.key.toLowerCase() : e.key.toLowerCase(), at: now }
      all.find((el) => el.textContent?.trim().toLowerCase().startsWith(typed.current.text))?.focus()
    }
  }
  return (
    <>
      {trigger({
        ...pop.trigger,
        onClick: () => {
          pop.trigger.onClick()
          requestAnimationFrame(() => (buttons().find((b) => b.ariaChecked === 'true') ?? buttons()[0])?.focus({ focusVisible: false }))
        },
      })}
      {/* The menu itself isn't a tab stop; its items take focus. */}
      <div {...pop.panelProps} role="menu" tabIndex={-1} aria-label={label} className={cx(css.floating, css.menu)} onKeyDown={onKeyDown}>
        {header}
        {items.map((item, i) =>
          item === 'separator' ? (
            <hr key={i} className={css.separator} />
          ) : (
            <button
              key={i}
              type="button"
              role={item.selected === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={item.selected}
              tabIndex={-1}
              disabled={item.disabled}
              className={cx(css.menuItem, item.danger && css.dangerItem)}
              onClick={() => {
                pop.close()
                item.onSelect()
              }}
              onPointerMove={(e) => e.currentTarget.focus({ preventScroll: true })}
            >
              {item.icon}
              <span>
                {item.label}
                {item.hint && <small>{item.hint}</small>}
              </span>
              {item.selected && <span className={css.check} aria-hidden />}
            </button>
          ),
        )}
      </div>
    </>
  )
}
