import { MAX, type Answers, type AnswerValue, type FileAnswer, type FormField, type FormSchema } from '@pageflow/shared'
import { tooLong } from '../auth/validate'

/** Rules for answering a form. The server checks the same things again. */

export const isEmpty = (value: AnswerValue | undefined) =>
  value === undefined || value === null || (typeof value === 'string' ? !value.trim() : value.length === 0)

/** The longest answer by type of question, as on the server. */
const MAX_LENGTH: Partial<Record<FormField['type'], number>> = { short_text: 1000, long_text: MAX.answer, email: MAX.email, url: MAX.linkAddress, phone: 60, number: 60 }
export const lengthProblem = (field: FormField, text: string) =>
  tooLong(field.type === 'url' ? withProtocol(text.trim()) : text.trim(), MAX_LENGTH[field.type] ?? Infinity)

export function answerProblem(field: FormField, value: AnswerValue | undefined): string | null {
  if (field.type === 'section') return null
  if (isEmpty(value)) {
    if (!field.required) return null
    if (field.type === 'file') return 'Add a file.'
    if (field.type === 'choice' || field.type === 'dropdown') return 'Choose one.'
    return field.type === 'checkboxes' ? 'Choose at least one.' : 'Please answer this question.'
  }
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return 'Enter a full email address, like name@example.com.'
  if (field.type === 'url' && !/^https?:\/\/[^\s/]+\.\S+$/i.test(withProtocol(text))) return 'Enter a full link, like https://example.com.'
  if (field.type === 'phone' && text.replace(/\D/g, '').length < 5) return 'Enter a full phone number.'
  if (field.type === 'number' && !/^(?=.*\d)[-+]?(\d[\d\s,]*)?(\.\d+)?$/.test(text)) return 'Enter a number.'
  return lengthProblem(field, text)
}

export function answerProblems(schema: FormSchema, answers: Answers): Record<string, string> {
  const problems: Record<string, string> = {}
  for (const field of schema.fields) {
    const problem = answerProblem(field, answers[field.id])
    if (problem) problems[field.id] = problem
  }
  return problems
}

const withProtocol = (text: string) => (/^[a-z][a-z\d+.-]*:/i.test(text) ? text.replace(/^https?:/i, (p) => p.toLowerCase()) : `https://${text}`)

/** What is sent: trimmed, links with their protocol, nothing from questions that are gone. */
export function cleanAnswers(schema: FormSchema, answers: Answers): Answers {
  const clean: Answers = {}
  for (const field of schema.fields) {
    const value = answers[field.id]
    if (value === undefined || isEmpty(value)) continue
    clean[field.id] = typeof value !== 'string' ? value : field.type === 'url' ? withProtocol(value.trim()) : value.trim()
  }
  return clean
}

const isFile = (v: unknown): v is FileAnswer => {
  const file = v as Partial<FileAnswer> | null
  return typeof file === 'object' && typeof file?.name === 'string' && typeof file.url === 'string' && typeof file.size === 'number' && typeof file.type === 'string'
}
/** Keeps stored answers that still fit the form’s questions. */
export function fitAnswers(schema: FormSchema, stored: unknown): Answers {
  const answers: Answers = {}
  if (typeof stored !== 'object' || stored === null) return answers
  for (const field of schema.fields) {
    const value = (stored as Record<string, unknown>)[field.id]
    const allowed = (v: unknown) => field.options?.includes(v as string) ?? false
    if (field.type === 'file') {
      if (Array.isArray(value) && value.every(isFile)) answers[field.id] = value
    } else if (field.type === 'checkboxes') {
      if (Array.isArray(value)) answers[field.id] = value.filter((v): v is string => typeof v === 'string' && allowed(v))
    } else if (typeof value === 'string' && field.type !== 'section' && (!field.options || allowed(value))) answers[field.id] = value
  }
  return answers
}

/** Lets phones and browsers offer saved details for the questions most people have saved. */
export function autocompleteFor(field: FormField): string | undefined {
  if (field.type === 'email') return 'email'
  if (field.type === 'phone') return 'tel'
  if (field.type === 'url') return 'url'
  if (field.type !== 'short_text') return undefined
  const label = field.label.trim().toLowerCase().replace(/[?:*]+$/, '')
  if (/^(your |full |your full )?name$/.test(label)) return 'name'
  if (/^(your )?(business|company|organi[sz]ation)( name)?$/.test(label)) return 'organization'
  return undefined
}

export const MAX_FILES = 5
export const FILE_TYPES = 'image/png,image/jpeg,image/webp,image/gif,application/pdf'
export const FILE_HINT = `PNG, JPG, WebP, GIF or PDF. Up to ${MAX_FILES} files, 5 MB each.`
export function fileProblem(file: Pick<File, 'size' | 'type'>): string | null {
  if (!FILE_TYPES.split(',').includes(file.type)) return 'Use a PNG, JPG, WebP, GIF or PDF file.'
  return file.size > 5 * 1024 * 1024 ? 'This file is larger than 5 MB.' : null
}
