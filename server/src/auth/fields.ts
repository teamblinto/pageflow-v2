import { invalid } from '../http/errors'

/** One line of text. Line breaks and control characters would otherwise reach email headers. */
export function requiredLine(value: string, field: string, missing: string, max = 80): string {
  const line = value.replace(/[\s\p{Cc}]+/gu, ' ').trim()
  if (!line) throw invalid({ [field]: missing })
  if (line.length > max) throw invalid({ [field]: `Use at most ${max} characters.` })
  return line
}
export const personName = (value: string): string => requiredLine(value, 'name', 'Enter your name.')
export const workspaceName = (value: string, field = 'name'): string => requiredLine(value, field, 'Enter a workspace name.')

/** One plain address. Separators and brackets are refused, so it can never turn into a list of recipients. */
const EMAIL = /^[^\s\p{Cc}@<>()[\],;:"\\]+@[^\s\p{Cc}@<>()[\],;:"\\]+\.[^\s\p{Cc}@<>()[\],;:"\\]+$/u
export function emailAddress(value: string): string {
  const email = value.trim().toLowerCase()
  if (!email) throw invalid({ email: 'Enter an email address.' })
  if (email.length > 254 || !EMAIL.test(email)) throw invalid({ email: 'Enter a full email address.' })
  return email
}
