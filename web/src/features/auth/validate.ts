export const MIN_PASSWORD = 8

export const emailProblem = (email: string) =>
  email.trim() === '' ? 'Enter an email address.' : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? null : 'Enter a full email address.'

export const newPasswordProblem = (password: string) => (password.length < MIN_PASSWORD ? `Use at least ${MIN_PASSWORD} characters.` : null)
