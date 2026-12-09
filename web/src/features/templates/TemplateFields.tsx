import type { ApiError } from '@pageflow/shared'
import { useId } from 'react'
import { useTemplates } from '@/api/queries'
import { Field, Input, Textarea } from '@/ui/Field'
import type { Details } from './details'

const SUGGESTED = ['Services', 'Products', 'Studios', 'Events']

export function TemplateFields({ value, onChange, error }: { value: Details; onChange: (value: Details) => void; error: ApiError | null }) {
  const id = useId()
  const templates = useTemplates().data ?? []
  const categories = [...new Set([...templates.map((t) => t.category), ...SUGGESTED])].filter(Boolean).sort()
  return (
    <>
      <Field label="Name" error={error?.fields['name']} required>
        {(props) => (
          // The dialog opened to ask for this.
          // eslint-disable-next-line jsx-a11y/no-autofocus
          <Input {...props} autoFocus maxLength={60} autoComplete="off" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} />
        )}
      </Field>
      <Field label="Description" hint="Who is it for? This helps the team choose." optional>
        {(props) => <Textarea {...props} rows={2} maxLength={200} value={value.description} onChange={(e) => onChange({ ...value, description: e.target.value })} />}
      </Field>
      <Field label="Category" hint="Pick one or type a new one." optional>
        {(props) => (
          <>
            <Input {...props} list={id} maxLength={32} autoComplete="off" value={value.category} onChange={(e) => onChange({ ...value, category: e.target.value })} />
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
