import { Eye, EyeOff } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { cx } from '@/lib/cx'
import { IconButton } from '@/ui/Button'
import { Field, Input } from '@/ui/Field'
import css from './form.module.css'
import { MIN_PASSWORD } from './validate'

interface PasswordFieldProps {
  label: string
  name: string
  value: string
  onChange: (value: string) => void
  error: string | null | undefined
  /** `new` states the rule and asks the browser to suggest a password. */
  kind: 'current' | 'new'
  hint?: ReactNode
  className?: string
}
export function PasswordField({ label, name, value, onChange, error, kind, hint, className }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false)
  return (
    <Field label={label} error={error} required hint={hint ?? (kind === 'new' && `At least ${MIN_PASSWORD} characters.`)} className={cx(css.field, className)}>
      {(control) => (
        <span className={css.password}>
          <Input
            {...control}
            name={name}
            type={visible ? 'text' : 'password'}
            autoComplete={`${kind}-password`}
            autoCapitalize="none"
            spellCheck={false}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
          <IconButton size="sm" label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`} onClick={() => setVisible(!visible)}>
            {visible ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
          </IconButton>
        </span>
      )}
    </Field>
  )
}
