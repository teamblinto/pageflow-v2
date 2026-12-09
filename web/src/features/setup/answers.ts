import type { AnswerValue, BriefAnswer, Submission } from '@pageflow/shared'

const text = (value: AnswerValue | undefined) => (Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v : v.name)).join(', ') : (value ?? ''))

/** True when the project's copy no longer matches what the client sent. */
export function wasEdited(copy: BriefAnswer[], original: Submission): boolean {
  const sent = original.schema.fields.filter((f) => f.type !== 'section' && text(original.answers[f.id]) !== '')
  return copy.length !== sent.length || copy.some((a) => a.value !== text(original.answers[a.id]))
}
