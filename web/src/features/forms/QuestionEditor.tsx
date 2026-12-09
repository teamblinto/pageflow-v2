import { MAX, type FieldType, type FormField } from '@pageflow/shared'
import { ArrowDown, ArrowUp, Copy, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { IconButton } from '@/ui/Button'
import { Field, Input, Select, Switch, Textarea } from '@/ui/Field'
import { tooLong } from '../auth/validate'
import css from './editor.module.css'
import { OptionsEditor } from './OptionsEditor'
import { QUESTION_TYPES, TYPE_ORDER } from './questionTypes'
import { convertField, hasExample, hasOptions } from './schema'

interface QuestionEditorProps {
  field: FormField
  first: boolean
  last: boolean
  problems: string[]
  onChange: (next: FormField) => void
  onMove: (delta: -1 | 1) => void
  onDuplicate: () => void
  onDelete: () => void
}
export function QuestionEditor({ field, first, last, problems, onChange, onMove, onDuplicate, onDelete }: QuestionEditorProps) {
  const [earlier, setEarlier] = useState(field.options)
  const section = field.type === 'section'
  const patch = (change: Partial<FormField>) => onChange({ ...field, ...change })
  const labelProblem = field.label.trim() ? undefined : problems[0]
  const optionProblem = hasOptions(field.type) ? problems.find((p) => p !== labelProblem) : undefined
  return (
    <div className={css.editing}>
      <div className={css.pair}>
        <Field label={section ? 'Heading' : 'Question'} error={labelProblem}>
          {(control) => (
            <Textarea
              {...control}
              // Opening a question means typing its text.
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
              rows={1}
              maxLength={MAX.questionLabel}
              className={css.questionText}
              style={{ minHeight: 'var(--control)' }}
              value={field.label}
              onChange={(e) => patch({ label: e.target.value.replace(/\s*\n\s*/g, ' ') })}
              onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
            />
          )}
        </Field>
        <Field label="Type" className={css.type}>
          {(control) => (
            <Select
              {...control}
              value={field.type}
              onChange={(e) => {
                if (field.options) setEarlier(field.options)
                onChange(convertField(field, e.target.value as FieldType, earlier))
              }}
            >
              {TYPE_ORDER.map((type) => (
                <option key={type} value={type}>
                  {QUESTION_TYPES[type].label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {hasOptions(field.type) && <OptionsEditor options={field.options ?? []} onChange={(options) => patch({ options })} error={optionProblem} />}
      <div className={css.pair}>
        <Field label={section ? 'Text below' : 'Help text'} error={tooLong(field.help, MAX.questionHelp)} optional>
          {(control) => <Input {...control} value={field.help} onChange={(e) => patch({ help: e.target.value })} />}
        </Field>
        {hasExample(field.type) && (
          <Field label="Example answer" optional>
            {(control) => <Input {...control} maxLength={MAX.placeholder} value={field.placeholder ?? ''} onChange={(e) => patch({ placeholder: e.target.value || undefined })} />}
          </Field>
        )}
      </div>
      <div className={css.tools}>
        {!section && <Switch label="Required" className={css.required} checked={field.required} onChange={(required) => patch({ required })} />}
        <div role="group" aria-label={section ? 'Section heading' : 'Question'} className={css.toolButtons}>
          <IconButton label="Move up" shortcut="Alt ↑" disabled={first} onClick={() => onMove(-1)}>
            <ArrowUp size={17} aria-hidden />
          </IconButton>
          <IconButton label="Move down" shortcut="Alt ↓" disabled={last} onClick={() => onMove(1)}>
            <ArrowDown size={17} aria-hidden />
          </IconButton>
          <IconButton label="Duplicate" onClick={onDuplicate}>
            <Copy size={16} aria-hidden />
          </IconButton>
          <IconButton label="Delete" onClick={onDelete}>
            <Trash2 size={16} aria-hidden />
          </IconButton>
        </div>
      </div>
    </div>
  )
}
