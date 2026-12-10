import { CircleAlert, X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '@/lib/cx'
import { useTopDialog } from './dialogStack'
import css from './overlays.module.css'

interface ToastOptions {
  message: string
  tone?: 'neutral' | 'error'
  action?: { label: string; onClick: () => void }
}
const ToastContext = createContext<(toast: ToastOptions) => void>(() => undefined)
export const useToast = () => useContext(ToastContext)

let nextId = 0
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<(ToastOptions & { id: number })[]>([])
  const region = useRef<HTMLDivElement>(null)
  const dialog = useTopDialog()
  const remove = useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), [])
  const add = useCallback((toast: ToastOptions) => setToasts((all) => [...all.filter((t) => t.message !== toast.message).slice(-2), { ...toast, id: ++nextId }]), [])

  useEffect(() => {
    const el = region.current
    // A dialog that just closed took the region with it. This runs again for the next one.
    if (!el?.isConnected || toasts.length === 0) return
    // Re-entering the top layer keeps messages above dialogs opened since.
    if (el.matches(':popover-open')) el.hidePopover()
    el.showPopover()
  }, [toasts, dialog])

  return (
    <ToastContext value={add}>
      {children}
      {createPortal(
        <div ref={region} popover="manual" className={css.toasts} role="status" aria-live="polite">
          {toasts.map((t) => (
            <ToastItem key={t.id} toast={t} onClose={() => remove(t.id)} />
          ))}
        </div>,
        dialog ?? document.body,
      )}
    </ToastContext>
  )
}

function ToastItem({ toast, onClose }: { toast: ToastOptions; onClose: () => void }) {
  const [held, setHeld] = useState(false)
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })
  useEffect(() => {
    if (held) return
    const timer = setTimeout(() => close.current(), toast.tone === 'error' || toast.action ? 8000 : 4000)
    return () => clearTimeout(timer)
  }, [held, toast])
  return (
    <div className={cx(css.toast, toast.tone === 'error' && css.toastError)} onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      {toast.tone === 'error' && <CircleAlert size={16} aria-hidden />}
      <span>{toast.message}</span>
      {toast.action && (
        <button
          type="button"
          className={css.toastAction}
          onClick={() => {
            toast.action?.onClick()
            onClose()
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button type="button" aria-label="Dismiss" onClick={onClose}>
        <X size={15} aria-hidden />
      </button>
    </div>
  )
}
