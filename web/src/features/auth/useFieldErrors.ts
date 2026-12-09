import type { ApiError } from '@pageflow/shared'
import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'

type Errors = Record<string, string | null | undefined>

/** Messages beside the fields of one form. Showing them moves focus to the first. */
export function useFieldErrors() {
  const form = useRef<HTMLFormElement>(null)
  const [errors, setErrors] = useState<Errors>({})

  /** Returns true when there was something to show. */
  const show = (next: Errors): boolean => {
    // The fields must be marked before one can be found and focused.
    flushSync(() => setErrors(next))
    const first = form.current?.querySelector<HTMLInputElement>('[aria-invalid]')
    first?.focus()
    return Object.values(next).some(Boolean)
  }
  const clear = (name: string) => setErrors((all) => (all[name] ? { ...all, [name]: null } : all))
  /** For `useAction`: true when the server's answer belongs beside a field. */
  const fromServer = (error: ApiError) =>
    // It may name something this form has no field for. Then the message still has to appear.
    error.code === 'invalid' && show(error.fields) && form.current?.querySelector('[aria-invalid]') != null

  return { form, errors, show, clear, fromServer }
}
