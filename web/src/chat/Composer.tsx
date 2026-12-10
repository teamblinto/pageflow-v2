import { MAX, type ModelOption } from '@pageflow/shared'
import { ArrowUp, ChevronDown, Square } from 'lucide-react'
import { useId, type ChangeEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { useModels } from '@/api/queries'
import { cx } from '@/lib/cx'
import { isSubmitKey } from '@/lib/keys'
import { Button, IconButton } from '@/ui/Button'
import { Menu } from '@/ui/Popover'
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

/** The chosen model if it can run, otherwise the default, otherwise any that can. */
export const usableModel = (models: ModelOption[] | undefined, id: string) =>
  models?.find((m) => m.id === id && m.available) ?? models?.find((m) => m.isDefault && m.available) ?? models?.find((m) => m.available)

export function ModelMenu({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const models = useModels().data
  const current = usableModel(models, value)
  if (!models) return null
  return (
    <Menu
      label="Model"
      align="start"
      trigger={(props) => (
        <Button {...props} size="sm" variant="ghost">
          <span className="sr-only">Model: </span>{current?.label ?? 'AI unavailable'}<ChevronDown size={14} aria-hidden />
        </Button>
      )}
      items={models.map((m) => ({ label: m.label, hint: m.available ? m.description : 'Not connected', disabled: !m.available, selected: m.id === current?.id, onSelect: () => onChange(m.id) }))}
    />
  )
}
