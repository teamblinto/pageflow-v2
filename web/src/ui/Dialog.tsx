import { X } from 'lucide-react'
import { createContext, use, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { cx } from '@/lib/cx'
import { Button, IconButton } from './Button'
import { InHidden } from './deleted'
import { pushDialog } from './dialogStack'
import css from './overlays.module.css'

interface DialogProps {
  open: boolean
  onClose: () => void
  title: string
  description?: ReactNode
  /** Buttons, primary last. */
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg'
  /** `left` and `right` slide in as full-height panels. */
  placement?: 'center' | 'left' | 'right'
  hideTitle?: boolean
  /** False while losing input would hurt: only explicit buttons and Escape close it. */
  lightDismiss?: boolean
  className?: string
  children?: ReactNode
}
export function Dialog(props: DialogProps) {
  // Unmounting on close resets any form inside.
  return props.open && !use(InHidden) ? <OpenDialog {...props} /> : null
}

function OpenDialog({ onClose, title, description, footer, size = 'md', placement = 'center', hideTitle, lightDismiss = true, className, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  const [shown, setShown] = useState(false)
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    dialog.showModal()
    const pop = pushDialog(dialog)
    // Content mounts once the dialog is open, because `autoFocus` can't reach hidden elements.
    setShown(true)
    // Closing before removal lets the browser return focus to the opener.
    return () => {
      dialog.close()
      pop()
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      aria-describedby={description ? `${id}-desc` : undefined}
      className={cx(css.dialog, css[size], css[placement], className)}
      onCancel={(e) => {
        if (e.target !== ref.current) return
        e.preventDefault()
        onClose()
      }}
      onPointerDown={(e) => {
        if (!lightDismiss || e.target !== ref.current) return
        const r = ref.current.getBoundingClientRect()
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose()
      }}
    >
      {shown && (
        <>
          <header className={hideTitle ? 'sr-only' : css.dialogHead}>
            <h1 id={`${id}-title`} tabIndex={-1}>{title}</h1>
            {!hideTitle && (
              <IconButton label="Close" size="sm" onClick={onClose}>
                <X size={18} aria-hidden />
              </IconButton>
            )}
          </header>
          {description && (
            <p id={`${id}-desc`} className={css.dialogText}>
              {description}
            </p>
          )}
          {children}
          {footer && <footer className={css.dialogFoot}>{footer}</footer>}
        </>
      )}
    </dialog>
  )
}

interface ConfirmOptions {
  title: string
  body?: ReactNode
  confirmLabel: string
  danger?: boolean
}
const ConfirmContext = createContext<(options: ConfirmOptions) => Promise<boolean>>(() => Promise.resolve(false))

/** `if (await confirm({ title: 'Delete form?', confirmLabel: 'Delete', danger: true })) …` */
export const useConfirm = () => useContext(ConfirmContext)

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<(ConfirmOptions & { resolve: (ok: boolean) => void }) | null>(null)
  const confirm = useCallback((options: ConfirmOptions) => new Promise<boolean>((resolve) => setPending({ ...options, resolve })), [])
  const answer = (ok: boolean) => {
    pending?.resolve(ok)
    setPending(null)
  }
  return (
    <ConfirmContext value={confirm}>
      {children}
      <Dialog
        open={pending !== null}
        onClose={() => answer(false)}
        title={pending?.title ?? ''}
        description={pending?.body}
        size="sm"
        footer={
          <>
            {/* The safe choice takes focus. */}
            {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
            <Button autoFocus onClick={() => answer(false)}>
              Cancel
            </Button>
            <Button variant={pending?.danger ? 'danger' : 'primary'} onClick={() => answer(true)}>
              {pending?.confirmLabel}
            </Button>
          </>
        }
      />
    </ConfirmContext>
  )
}
