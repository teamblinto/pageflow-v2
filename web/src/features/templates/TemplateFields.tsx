import { MAX } from '@pageflow/shared'
import { useId } from 'react'
import { useTemplates } from '@/api/queries'
import { Field, Input, Textarea } from '@/ui/Field'
import { tooLong } from '../auth/validate'
import type { Details } from './details'

const SUGGESTED = ['Services', 'Products', 'Studios', 'Events']

interface TemplateFieldsProps {
  value: Details
  onChange: (value: Details) => void
  errors: Record<string, string | null | undefined>
  /** Takes back the message beside a field once it is edited. */
  clear: (name: string) => void
}
export function TemplateFields({ value, onChange, errors, clear }: TemplateFieldsProps) {
  const id = useId()
  const templates = useTemplates().data ?? []
  const categories = [...new Set([...templates.map((t) => t.category), ...SUGGESTED])].filter(Boolean).sort()
  const edit = (name: keyof Details, text: string) => {
    clear(name)
    onChange({ ...value, [name]: text })
  }
  return (
    <>
      <Field label="Name" error={errors['name']} required>
        {(props) => (
          // The dialog opened to ask for this.
          // eslint-disable-next-line jsx-a11y/no-autofocus
          <Input {...props} autoFocus maxLength={60} autoComplete="off" value={value.name} onChange={(e) => edit('name', e.target.value)} />
        )}
      </Field>
      <Field label="Description" hint="Who is it for? This helps the team choose." error={tooLong(value.description, MAX.templateDescription) ?? errors['description']} optional>
        {(props) => <Textarea {...props} rows={2} value={value.description} onChange={(e) => edit('description', e.target.value)} />}
      </Field>
      <Field label="Category" hint="Pick one or type a new one." error={errors['category']} optional>
        {(props) => (
          <>
            <Input {...props} list={id} maxLength={32} autoComplete="off" value={value.category} onChange={(e) => edit('category', e.target.value)} />
            <datalist id={id}>
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </>
        )}
      </Field>
    </>
  )
}
