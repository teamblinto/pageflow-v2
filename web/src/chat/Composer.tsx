import { MAX } from '@pageflow/shared'
import { ArrowUp, Square } from 'lucide-react'
import { useId, type ChangeEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { cx } from '@/lib/cx'
import { isSubmitKey } from '@/lib/keys'
import { IconButton } from '@/ui/Button'
import css from './chat.module.css'

interface ComposerProps {
  value: string
  onChange: (value: string, event: ChangeEvent<HTMLTextAreaElement>) => void
  onSubmit: () => void
  /** Accessible name of the text box. */
  label: string
  placeholder?: string
  sendLabel?: string
  /** Request in flight. */
  sending?: boolean
  /** A run is active: the send button becomes Stop. */
  onStop?: (() => void) | undefined
  disabled?: boolean
  large?: boolean
  autoFocus?: boolean
  rows?: number
  inputRef?: Ref<HTMLTextAreaElement>
  /** Return true when the key was handled, for example by a mention list. */
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean | void
  /** Combobox attributes for a mention list. */
  inputProps?: Record<`aria-${string}`, string | boolean | undefined> & { role?: string }
  /** Controls on the left of the bottom row. */
  children?: ReactNode
  hint?: ReactNode
  className?: string
}
/** Enter sends, Shift+Enter adds a line. */
export function Composer({ value, onChange, onSubmit, label, placeholder, sendLabel = 'Send', sending, onStop, disabled, large, autoFocus, rows = 1, inputRef, onKeyDown, inputProps, children, hint, className }: ComposerProps) {
  const id = useId()
  // No `maxLength`: it would cut off the end of a pasted text without a word.
  const over = value.length - MAX.message
  const canSend = value.trim() !== '' && over <= 0 && !disabled && !sending && !onStop
  const submit = () => {
    if (canSend) onSubmit()
  }
  return (
    <form className={cx(css.composer, large && css.large, className)} onSubmit={(e) => { e.preventDefault(); submit() }}>
      <label htmlFor={id} className="sr-only">{label}</label>
      <textarea
        {...inputProps}
        id={id}
        ref={inputRef}
        rows={rows}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        aria-invalid={over > 0 || undefined}
        aria-describedby={over > 0 ? `${id}-over` : undefined}
        // The composer is the point of the screens that ask for this.
        // eslint-disable-next-line jsx-a11y/no-autofocus
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value, e)}
        onKeyDown={(e) => {
          if (onKeyDown?.(e)) return
          if (isSubmitKey(e)) {
            e.preventDefault()
            submit()
          }
        }}
      />
      {over > 0 && (
        <p id={`${id}-over`} className={css.tooLong}>
          <span role="alert">This is too long to send. The limit is {MAX.message.toLocaleString('en')} characters.</span> {over.toLocaleString('en')} over.
        </p>
      )}
      <div className={css.composerRow}>
        <div className={css.composerTools}>{children}</div>
        {hint && <span className={css.composerHint}>{hint}</span>}
        {onStop ? (
          <IconButton label="Stop" variant="primary" className={css.send} onClick={onStop}><Square size={13} fill="currentColor" aria-hidden /></IconButton>
        ) : (
          <IconButton label={sendLabel} type="submit" variant="primary" className={css.send} disabled={!canSend && !sending} loading={sending}><ArrowUp size={18} aria-hidden /></IconButton>
        )}
      </div>
    </form>
  )
}
