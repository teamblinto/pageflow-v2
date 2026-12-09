import type { Visibility } from '@pageflow/shared'
import { useId } from 'react'
import { Radio } from '@/ui/Field'
import css from './publishing.module.css'

export function VisibilityChoice({ value, onChange, disabled }: { value: Visibility; onChange: (value: Visibility) => void; disabled?: boolean }) {
  const name = useId()
  return (
    <fieldset className={css.choices} disabled={disabled}>
      <legend>Who can open it</legend>
      <Radio name={name} label="Private" hint="Members, and anyone you give a share link." checked={value === 'private'} onChange={() => onChange('private')} />
      <Radio name={name} label="Public" hint="Anyone with the address." checked={value === 'public'} onChange={() => onChange('public')} />
    </fieldset>
  )
}
