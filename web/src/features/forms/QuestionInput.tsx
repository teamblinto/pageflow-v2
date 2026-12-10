import type { AnswerValue, FileAnswer, FormField } from '@pageflow/shared'
import { useId } from 'react'
import { Button } from '@/ui/Button'
import { Checkbox, Field, Input, Radio, Select, Textarea } from '@/ui/Field'
import { autocompleteFor, lengthProblem } from './answers'
import { FileInput, type Waiting } from './FileInput'
import css from './respondent.module.css'
import { filledOptions } from './schema'

export type Upload = (file: File) => Promise<FileAnswer>
export type AnswerChange = AnswerValue | ((current: AnswerValue) => AnswerValue)

interface QuestionInputProps {
  field: FormField
  value: AnswerValue
  onChange: (next: AnswerChange) => void
  error?: string | undefined
  upload: Upload
  /** Files that aren't part of the answer yet. Must stay the same function. */
  onWaiting?: ((fieldId: string, waiting: Waiting) => void) | undefined
  /** Level of section headings. */
  sectionAs?: 'h2' | 'h3'
}

const INPUTS = {
  short_text: { type: 'text' },
  email: { type: 'email', inputMode: 'email', autoCapitalize: 'none', spellCheck: false },
  // Not type="url": browsers reject “example.com”, which we complete ourselves.
  url: { type: 'text', inputMode: 'url', autoCapitalize: 'none', spellCheck: false },
  phone: { type: 'tel', inputMode: 'tel' },
  number: { type: 'text', inputMode: 'decimal' },
  date: { type: 'date' },
} as const

/** One question as a client sees it. The public page, the preview and the editor all use this. */
export function QuestionInput({ field, value, onChange, error, upload, onWaiting, sectionAs: Heading = 'h2' }: QuestionInputProps) {
  const text = typeof value === 'string' ? value : ''
  if (field.type === 'section')
    return (
      <div className={css.section}>
        <Heading>{field.label}</Heading>
        {field.help && <p>{field.help}</p>}
      </div>
    )
  if (field.type === 'choice' || field.type === 'checkboxes') return <ChoiceQuestion {...{ field, value, onChange, error }} />
  return (
    <Field label={field.label} hint={field.help} error={error ?? lengthProblem(field, text)} required={field.required} optional={!field.required} className={css.question}>
      {(control) => {
        if (field.type === 'file') return <FileInput fieldId={field.id} control={control} value={value} onChange={onChange} upload={upload} onWaiting={onWaiting} />
        if (field.type === 'long_text') return <Textarea {...control} rows={4} placeholder={field.placeholder} value={text} onChange={(e) => onChange(e.target.value)} />
        if (field.type === 'dropdown')
          return (
            <Select {...control} value={text} onChange={(e) => onChange(e.target.value)}>
              <option value="">Choose one</option>
              {filledOptions(field).map((option, i) => (
                <option key={i}>{option}</option>
              ))}
            </Select>
          )
        return (
          <Input
            {...control}
            {...INPUTS[field.type as keyof typeof INPUTS]}
            className={field.type === 'date' || field.type === 'number' ? css.short : undefined}
            autoComplete={autocompleteFor(field)}
            placeholder={field.placeholder}
            value={text}
            onChange={(e) => onChange(e.target.value)}
          />
        )
      }}
    </Field>
  )
}

function ChoiceQuestion({ field, value, onChange, error }: Pick<QuestionInputProps, 'field' | 'value' | 'onChange' | 'error'>) {
  const id = useId()
  const many = field.type === 'checkboxes'
  const chosen: unknown[] = Array.isArray(value) ? value : [value]
  const Option = many ? Checkbox : Radio
  const toggle = (option: string, on: boolean) =>
    onChange(many ? filledOptions(field).filter((o) => (o === option ? on : chosen.includes(o))) : option)
  return (
    <fieldset className={css.choices} aria-describedby={[field.help && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined}>
      <legend>
        {field.label}
        {!field.required && <span> Optional</span>}
      </legend>
      {field.help && (
        <p id={`${id}-hint`} className={css.hint}>
          {field.help}
        </p>
      )}
      {filledOptions(field).map((option, i) => (
        <Option key={i} className={css.option} name={id} label={option} checked={chosen.includes(option)} required={field.required && !many} aria-invalid={error ? true : undefined} onChange={(e) => toggle(option, e.target.checked)} />
      ))}
      {!many && !field.required && typeof value === 'string' && value !== '' && (
        <Button
          size="sm"
          variant="ghost"
          className={css.clear}
          onClick={(e) => {
            // This button disappears with the answer.
            e.currentTarget.closest('fieldset')?.querySelector('input')?.focus()
            onChange(null)
          }}
        >
          Clear answer
        </Button>
      )}
      {error && (
        <p id={`${id}-error`} className={css.error} role="alert">
          {error}
        </p>
      )}
    </fieldset>
  )
}
