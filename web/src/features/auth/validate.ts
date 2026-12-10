import { MAX } from '@pageflow/shared'

export const MIN_PASSWORD = 8

export const emailProblem = (email: string) =>
  email.trim() === '' ? 'Enter an email address.' : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? null : 'Enter a full email address.'

export const newPasswordProblem = (password: string) => (password.length < MIN_PASSWORD ? `Use at least ${MIN_PASSWORD} characters.` : tooLong(password, MAX.password))

/** For text that people paste. A `maxLength` would cut off the end without a word. */
export const tooLong = (text: string, max: number) =>
  text.length > max ? `Use at most ${max.toLocaleString('en')} characters. This has ${text.length.toLocaleString('en')}.` : null
