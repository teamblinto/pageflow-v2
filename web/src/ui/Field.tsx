import { ChevronDown, Search } from 'lucide-react'
import { useId, type ComponentProps, type ReactNode } from 'react'
import { cx } from '@/lib/cx'
import css from './controls.module.css'

export interface ControlProps {
  id: string
  'aria-describedby': string | undefined
  'aria-invalid': true | undefined
  required: boolean | undefined
}
interface FieldProps {
  label: ReactNode
  hint?: ReactNode
  error?: string | null | undefined
  required?: boolean
  /** Adds "optional" after the label. */
  optional?: boolean
  hideLabel?: boolean
  className?: string
  children: (control: ControlProps) => ReactNode
}
/** Label, hint and error around one control. Spread the argument on the control. */
export function Field({ label, hint, error, required, optional, hideLabel, className, children }: FieldProps) {
  const id = useId()
  return (
    <div className={cx(css.field, className)}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : css.label}>
        {label}
        {optional && <span className={css.optional}> Optional</span>}
      </label>
      {hint && (
        <p id={`${id}-hint`} className={css.hint}>
          {hint}
        </p>
      )}
      {children({
        id,
        'aria-describedby': [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined,
        'aria-invalid': error ? true : undefined,
        required,
      })}
      {error && (
        <p id={`${id}-error`} className={css.error} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

export const Input = ({ className, ...rest }: ComponentProps<'input'>) => <input {...rest} className={cx(css.input, className)} />

interface SearchInputProps {
  /** Accessible name. Also the placeholder unless one is given. */
  label: string
  placeholder?: string
  value: string
  onChange: (value: string) => void
  className?: string
}
export const SearchInput = ({ label, placeholder = label, value, onChange, className }: SearchInputProps) => (
  <div className={cx(css.search, className)}>
    <Search size={15} aria-hidden />
    <Input type="search" aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
  </div>
)

/** Grows with its text. Set `rows` for the starting height. */
export const Textarea = ({ className, rows = 3, ...rest }: ComponentProps<'textarea'>) => (
  <textarea {...rest} rows={rows} className={cx(css.input, css.textarea, className)} style={{ minHeight: `calc(${rows} * 1.5em + 1rem + 2px)`, ...rest.style }} />
)

export const Select = ({ className, children, ...rest }: ComponentProps<'select'>) => (
  <span className={cx(css.select, className)}>
    <select {...rest} className={css.input}>
      {children}
    </select>
    <ChevronDown size={16} aria-hidden />
  </span>
)

interface ChoiceProps extends Omit<ComponentProps<'input'>, 'type'> {
  label: ReactNode
  hint?: ReactNode
}
function Choice({ type, label, hint, className, ...rest }: ChoiceProps & { type: 'checkbox' | 'radio' }) {
  const id = useId()
  return (
    <label className={cx(css.choice, className)}>
      <input {...rest} type={type} aria-describedby={hint ? id : undefined} />
      <span>
        {label}
        {hint && (
          <span id={id} className={css.choiceHint}>
            {hint}
          </span>
        )}
      </span>
    </label>
  )
}
export const Checkbox = (props: ChoiceProps) => <Choice {...props} type="checkbox" />
export const Radio = (props: ChoiceProps) => <Choice {...props} type="radio" />

interface SwitchProps {
  label: ReactNode
  hint?: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
}
/** Takes effect immediately. Use a checkbox inside forms that are submitted. */
export function Switch({ label, hint, checked, onChange, disabled, className }: SwitchProps) {
  const id = useId()
  return (
    <div className={cx(css.switchRow, className)}>
      <div>
        <label htmlFor={id}>{label}</label>
        {hint && (
          <p id={`${id}-hint`} className={css.hint}>
            {hint}
          </p>
        )}
      </div>
      <input id={id} type="checkbox" role="switch" className={css.switch} checked={checked} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} onChange={(e) => onChange(e.target.checked)} />
    </div>
  )
}

interface SegmentedProps<T extends string> {
  label: string
  value: T
  onChange: (value: T) => void
  options: { value: T; label: string; icon?: ReactNode; hideLabel?: boolean; disabled?: boolean }[]
  className?: string
  /** Stretches to the container. */
  fill?: boolean
}
/** Two to four mutually exclusive views or values. */
export function Segmented<T extends string>({ label, value, onChange, options, className, fill }: SegmentedProps<T>) {
  const name = useId()
  return (
    <fieldset className={cx(css.segmented, fill && css.fill, className)}>
      <legend className="sr-only">{label}</legend>
      {options.map((o) => (
        <label key={o.value} data-tip={o.hideLabel ? o.label : undefined}>
          <input type="radio" name={name} value={o.value} checked={o.value === value} disabled={o.disabled} onChange={() => onChange(o.value)} />
          {o.icon}
          <span className={o.hideLabel ? 'sr-only' : undefined}>{o.label}</span>
        </label>
      ))}
    </fieldset>
  )
}
