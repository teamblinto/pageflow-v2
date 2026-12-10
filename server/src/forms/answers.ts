import { MAX, type Answers, type AnswerValue, type FileAnswer, type FormField, type FormSchema } from '@pageflow/shared'

/** The rules of `web/src/features/forms/answers.ts`, for input that didn't have to come from our page. */

export const MAX_FILES = 5
const MAX_LABEL = 120
const MAX_LENGTH: Partial<Record<FormField['type'], number>> = { short_text: 1000, long_text: MAX.answer, email: MAX.email, url: MAX.linkAddress, phone: 60, number: 60, date: 60, choice: MAX.option, dropdown: MAX.option }

const RETRY = 'This answer can’t be used. Answer again.'
class Problem extends Error {}
const refuse = (message: string): never => {
  throw new Problem(message)
}

function checkLength(type: FormField['type'], text: string): void {
  const max = MAX_LENGTH[type]
  if (max && text.length > max) refuse(`Use at most ${max.toLocaleString('en')} characters.`)
}
/** Strangers choose this text, so every pattern here and below must take time in proportion to its length. */
function cleanText(type: FormField['type'], value: string): string {
  checkLength(type, value.trim())
  const text = value.replace(/\r\n?/g, '\n').replace(/(?![\n\t])\p{Cc}/gu, '').trim()
  return type === 'long_text' ? text : text.replace(/\s+/g, (gap) => (/[\n\t]/.test(gap) ? ' ' : gap))
}
const withProtocol = (text: string) => (/^[a-z][a-z\d+.-]*:/i.test(text) ? text.replace(/^https?:/i, (p) => p.toLowerCase()) : `https://${text}`)
function isDate(text: string): boolean {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null
  // 31 February becomes a day in March instead of an error.
  return date !== null && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text)
}

function checkText(field: FormField, value: string): string {
  const text = field.type === 'url' ? withProtocol(value) : value
  // A link may just have become longer.
  checkLength(field.type, text)
  if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) refuse('Enter a full email address, like name@example.com.')
  if (field.type === 'url' && (/\s/.test(text) || !/^https?:\/\/[^\s/]+\.\S/.test(text) || !URL.canParse(text))) refuse('Enter a full link, like https://example.com.')
  if (field.type === 'phone' && text.replace(/\D/g, '').length < 5) refuse('Enter a full phone number.')
  if (field.type === 'number' && !/^(?=.*\d)[-+]?(\d[\d\s,]*)?(\.\d+)?$/.test(text)) refuse('Enter a number.')
  if (field.type === 'date' && !isDate(text)) refuse('Enter a full date.')
  if ((field.type === 'choice' || field.type === 'dropdown') && !field.options?.includes(text)) refuse('Choose one of the options.')
  return text
}

const isEmpty = (value: AnswerValue) => value === null || value.length === 0
function required(field: FormField): string {
  if (field.type === 'file') return 'Add a file.'
  if (field.type === 'choice' || field.type === 'dropdown') return 'Choose one.'
  return field.type === 'checkboxes' ? 'Choose at least one.' : 'Please answer this question.'
}

/** The answer as it is stored, or null when there is none. */
function checkAnswer(field: FormField, input: AnswerValue, takeFile: (address: string) => FileAnswer | null): AnswerValue {
  const value = typeof input === 'string' ? cleanText(field.type, input) : input
  if (value === null || isEmpty(value)) return field.required ? refuse(required(field)) : null
  if (typeof value === 'string') return field.type === 'checkboxes' || field.type === 'file' ? refuse(RETRY) : checkText(field, value)
  if (field.type === 'checkboxes') {
    if (value.some((v) => typeof v !== 'string' || !field.options?.includes(v))) refuse('Choose from the options.')
    return (field.options ?? []).filter((o) => (value as string[]).includes(o))
  }
  if (field.type !== 'file') return refuse(RETRY)
  if (value.length > MAX_FILES) refuse(`You can add up to ${MAX_FILES} files.`)
  return value.map((v) => (typeof v === 'string' ? refuse(RETRY) : (takeFile(v.url) ?? refuse(`“${v.name}” is no longer here. Remove it and add it again.`))))
}

/** Goes through the questions, not through the input, so anything else that was sent is dropped. */
export function checkAnswers(schema: FormSchema, input: Answers, takeFile: (address: string) => FileAnswer | null): { answers: Answers; problems: Record<string, string> } {
  const answers: Answers = {}
  const problems: Record<string, string> = {}
  for (const field of schema.fields) {
    if (field.type === 'section') continue
    try {
      const value = checkAnswer(field, input[field.id] ?? null, takeFile)
      if (value !== null) answers[field.id] = value
    } catch (e) {
      if (!(e instanceof Problem)) throw e
      problems[field.id] = e.message
    }
  }
  return { answers, problems }
}

/** The first written answer, which is usually the name of the business. */
export function labelOf(schema: FormSchema, answers: Answers): string {
  const first = schema.fields.map((f) => answers[f.id]).find((v) => typeof v === 'string')
  if (!first) return 'Untitled response'
  const line = [...first.replace(/\s+/g, ' ')]
  return line.length > MAX_LABEL ? `${line.slice(0, MAX_LABEL - 1).join('').trimEnd()}…` : line.join('')
}
