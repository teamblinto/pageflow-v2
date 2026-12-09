import { ApiError, type FieldType, type FormField, type FormSchema } from '@pageflow/shared'
import { formSchema } from '@pageflow/shared/rpc'
import { newId } from '../util'

const CHOICES = new Set<FieldType>(['choice', 'checkboxes', 'dropdown'])
export const hasOptions = (field: FormField) => CHOICES.has(field.type)

export const newSchema = (title: string): FormSchema => ({
  title,
  description: '',
  submitLabel: 'Send',
  thanksMessage: 'Thanks. Your answers have been sent.',
  fields: [{ id: newId('q'), type: 'short_text', label: 'Business name', help: '', required: true }],
})

/**
 * Checks only the shape, because a draft is allowed to be unfinished. Parsing also puts the
 * keys in one order, so two schemas are the same when their JSON is.
 */
export function checkDraft(input: FormSchema): FormSchema {
  const draft: FormSchema = formSchema.parse(input)
  const ids = new Set(draft.fields.map((f) => f.id))
  if (ids.size < draft.fields.length) throw new ApiError('invalid', 'Two questions have the same id.')
  // Answers are looked up by id, and every object already has these.
  if (draft.fields.some((f) => f.id in {})) throw new ApiError('invalid', 'A question has an id that can’t be used.')
  if (draft.fields.some((f) => f.options && !hasOptions(f))) throw new ApiError('invalid', 'Only choice questions can have options.')
  return draft
}

/** Removes spaces and empty options that visitors shouldn't see. */
function tidy(schema: FormSchema): FormSchema {
  return {
    ...schema,
    title: schema.title.trim(),
    description: schema.description.trim(),
    submitLabel: schema.submitLabel.trim() || 'Send',
    thanksMessage: schema.thanksMessage.trim() || 'Thanks. Your answers have been sent.',
    fields: schema.fields.map((f) => ({ ...f, label: f.label.trim(), help: f.help.trim(), ...(f.options && { options: f.options.map((o) => o.trim()).filter(Boolean) }) })),
  }
}

/** What visitors will see, or the first reason why this draft isn't ready for them. */
export function checkPublishable(draft: FormSchema): FormSchema {
  const schema = tidy(draft)
  const choices = schema.fields.filter(hasOptions).map((f) => (f.options ?? []).map((o) => o.toLowerCase()))
  const refuse = (message: string) => new ApiError('invalid', message)
  if (!schema.title) throw refuse('Give the form a title.')
  if (schema.fields.every((f) => f.type === 'section')) throw refuse('Add at least one question first.')
  if (schema.fields.some((f) => !f.label)) throw refuse('Every question needs a title.')
  if (choices.some((options) => options.length < 2)) throw refuse('Choice questions need at least two options.')
  if (choices.some((options) => new Set(options).size < options.length)) throw refuse('A choice question has the same option twice.')
  return schema
}
