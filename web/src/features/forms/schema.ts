import type { FieldType, FormField, FormSchema } from '@pageflow/shared'

/** Editing rules for a form. Every function returns a new value. */

const CHOICE_TYPES = new Set<FieldType>(['choice', 'checkboxes', 'dropdown'])
const TYPED = new Set<FieldType>(['short_text', 'long_text', 'email', 'url', 'phone', 'number'])
export const hasOptions = (type: FieldType) => CHOICE_TYPES.has(type)
export const hasExample = (type: FieldType) => TYPED.has(type)

const newId = () => `q_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`

export const newField = (type: FieldType): FormField => ({
  id: newId(),
  type,
  label: '',
  help: '',
  required: false,
  ...(hasOptions(type) && { options: ['', ''] }),
})

/** Keeps whatever the new type can use. `options` brings back choices from before a detour through another type. */
export function convertField({ id, label, help, required, placeholder, options }: FormField, type: FieldType, earlier?: string[]): FormField {
  return {
    id,
    type,
    label,
    help,
    required: type !== 'section' && required,
    ...(hasOptions(type) && { options: options ?? earlier ?? ['', ''] }),
    ...(hasExample(type) && placeholder !== undefined && { placeholder }),
  }
}

export const updateField = (schema: FormSchema, next: FormField): FormSchema => ({
  ...schema,
  fields: schema.fields.map((f) => (f.id === next.id ? next : f)),
})
export const insertField = (schema: FormSchema, index: number, field: FormField): FormSchema => ({
  ...schema,
  fields: schema.fields.toSpliced(index, 0, field),
})
export const removeField = (schema: FormSchema, id: string): FormSchema => ({ ...schema, fields: schema.fields.filter((f) => f.id !== id) })

export const copyField = (field: FormField): FormField => ({ ...structuredClone(field), id: newId() })

export function moveField(schema: FormSchema, id: string, to: number): FormSchema {
  const field = schema.fields.find((f) => f.id === id)
  if (!field || to < 0 || to >= schema.fields.length || schema.fields[to] === field) return schema
  return insertField(removeField(schema, id), to, field)
}

/** Pasted lists become one option per line, without bullets or numbering. */
export const splitOptions = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter(Boolean)

export interface Problem {
  /** Null when it concerns the whole form. */
  fieldId: string | null
  message: string
}
/** What stops this draft from being published. */
export function findProblems(schema: FormSchema): Problem[] {
  const problems: Problem[] = []
  if (!schema.title.trim()) problems.push({ fieldId: null, message: 'Give the form a title.' })
  if (schema.fields.every((f) => f.type === 'section')) problems.push({ fieldId: null, message: 'Add at least one question.' })
  for (const field of schema.fields) {
    const add = (message: string) => problems.push({ fieldId: field.id, message })
    if (!field.label.trim()) add(field.type === 'section' ? 'Write the heading.' : 'Write the question.')
    if (!hasOptions(field.type)) continue
    const options = filledOptions(field)
    if (options.length < 2) add('Add at least two options.')
    else if (new Set(options.map((o) => o.toLowerCase())).size < options.length) add('Two options are the same.')
  }
  return problems
}

export const filledOptions = (field: FormField) => (field.options ?? []).map((o) => o.trim()).filter(Boolean)

/** Removes leftovers that visitors shouldn’t see. Returns the same object when there are none. */
export function tidySchema(schema: FormSchema): FormSchema {
  const tidy: FormSchema = {
    ...schema,
    title: schema.title.trim(),
    description: schema.description.trim(),
    submitLabel: schema.submitLabel.trim() || 'Send',
    thanksMessage: schema.thanksMessage.trim() || 'Thanks. Your answers have been sent.',
    fields: schema.fields.map((f) => ({ ...f, label: f.label.trim(), help: f.help.trim(), ...(f.options && { options: filledOptions(f) }) })),
  }
  return sameSchema(tidy, schema) ? schema : tidy
}
export const sameSchema = (a: FormSchema, b: FormSchema) => JSON.stringify(a) === JSON.stringify(b)
