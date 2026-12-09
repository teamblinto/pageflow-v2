import type { PageContent, StyleVariable } from '@pageflow/shared'
import { useId } from 'react'
import { Segmented, Select, Field } from '@/ui/Field'
import css from './content.module.css'
import { colourNames, optionNames } from './styleNames'

interface StyleProps {
  variable: StyleVariable
  value: string
  onChange: (value: string) => void
}
function Swatches({ variable, value, onChange }: StyleProps) {
  const name = useId()
  const names = colourNames(variable.options)
  return (
    <fieldset className={css.swatches}>
      <legend>{variable.label}</legend>
      {variable.options.map((option, i) => (
        <label key={option} data-tip={names[i]} style={{ '--swatch': option } as React.CSSProperties}>
          <input type="radio" name={name} value={option} checked={option === value} onChange={() => onChange(option)} aria-label={names[i]} />
        </label>
      ))}
      <span className={css.swatchName} aria-hidden>{names[variable.options.indexOf(value)]}</span>
    </fieldset>
  )
}
function Choices({ variable, value, onChange }: StyleProps) {
  const names = optionNames(variable.options)
  const options = variable.options.map((option, i) => ({ value: option, label: names[i] ?? option }))
  if (options.length > 4)
    return (
      <Field label={variable.label}>
        {(p) => <Select {...p} value={value} onChange={(e) => onChange(e.target.value)}>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select>}
      </Field>
    )
  return (
    <div className={css.choices}>
      <p aria-hidden>{variable.label}</p>
      <Segmented label={variable.label} value={value} onChange={onChange} options={options} />
    </div>
  )
}

export function StyleFields({ variables, content, onChange }: { variables: StyleVariable[]; content: PageContent; onChange: (variables: Record<string, string>) => void }) {
  return variables.map((variable) => {
    const Control = variable.type === 'color' ? Swatches : Choices
    return <Control key={variable.name} variable={variable} value={content.variables[variable.name] ?? variable.default} onChange={(value) => onChange({ [variable.name]: value })} />
  })
}
