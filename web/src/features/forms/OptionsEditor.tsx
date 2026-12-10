import { MAX } from '@pageflow/shared'
import { Plus, X } from 'lucide-react'
import { useEffect, useRef, type ClipboardEvent, type KeyboardEvent } from 'react'
import { isSubmitKey } from '@/lib/keys'
import { Button, IconButton } from '@/ui/Button'
import { Input } from '@/ui/Field'
import css from './editor.module.css'
import { optionsProblem, splitOptions } from './schema'

/** Enter adds the next option, Backspace in an empty one removes it, pasted lines become options. */
export function OptionsEditor({ options, onChange, error: found }: { options: string[]; onChange: (options: string[]) => void; error: string | undefined }) {
  // Pasted lists can be longer than what fits.
  const error = optionsProblem(options) ?? found
  const list = useRef<HTMLFieldSetElement>(null)
  const focusNext = useRef<number | null>(null)
  useEffect(() => {
    if (focusNext.current === null) return
    const input = list.current?.querySelectorAll('input')[focusNext.current]
    focusNext.current = null
    input?.focus()
    input?.setSelectionRange(input.value.length, input.value.length)
  }, [options])

  const change = (next: string[], focus: number) => {
    focusNext.current = focus
    onChange(next)
  }
  const remove = (i: number) => change(options.toSpliced(i, 1), Math.max(0, i - 1))
  const onKeyDown = (e: KeyboardEvent, i: number) => {
    if (isSubmitKey(e)) {
      e.preventDefault()
      change(options.toSpliced(i + 1, 0, ''), i + 1)
    } else if (e.key === 'Backspace' && options[i] === '' && options.length > 1) {
      e.preventDefault()
      remove(i)
    }
  }
  const onPaste = (e: ClipboardEvent<HTMLInputElement>, i: number) => {
    const lines = splitOptions(e.clipboardData.getData('text'))
    if (lines.length < 2) return
    e.preventDefault()
    const { value, selectionStart, selectionEnd } = e.currentTarget
    const [first = '', ...rest] = lines
    const merged = value.slice(0, selectionStart ?? value.length) + first + value.slice(selectionEnd ?? value.length)
    // Blank options below would only be in the way of a pasted list.
    const after = options.slice(i + 1).filter((o) => o.trim())
    change([...options.slice(0, i), merged, ...rest, ...after], i + rest.length)
  }
  return (
    <fieldset ref={list} className={css.options}>
      <legend>Options</legend>
      {options.map((option, i) => (
        <div key={i} className={css.optionRow}>
          <Input aria-label={`Option ${i + 1}`} placeholder={`Option ${i + 1}`} maxLength={MAX.option} value={option} aria-invalid={error ? true : undefined} onChange={(e) => onChange(options.with(i, e.target.value))} onKeyDown={(e) => onKeyDown(e, i)} onPaste={(e) => onPaste(e, i)} />
          <IconButton label={`Remove option ${i + 1}`} disabled={options.length === 1} onClick={() => remove(i)}>
            <X size={16} aria-hidden />
          </IconButton>
        </div>
      ))}
      {error && (
        <p className={css.problem} role="alert">
          {error}
        </p>
      )}
      <Button size="sm" variant="ghost" icon={<Plus size={15} aria-hidden />} className={css.addOption} onClick={() => change([...options, ''], options.length)}>
        Add option
      </Button>
    </fieldset>
  )
}
