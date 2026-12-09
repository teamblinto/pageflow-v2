import type { AssetRef } from '@pageflow/shared'
import { useEffect, useId, useState, type ChangeEvent, type Dispatch, type KeyboardEvent, type RefObject, type SetStateAction } from 'react'
import { useSearch } from '@/api/queries'
import { findQuery, matching, pickMention, type Draft } from './mentions'

/** Types into the box as the user would, so undo keeps working and `onChange` runs. */
export function typeInto(el: HTMLTextAreaElement, start: number, end: number, text: string): void {
  el.focus()
  el.setSelectionRange(start, end)
  if (document.execCommand('insertText', false, text)) return
  el.setRangeText(text, start, end, 'end')
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

/** The @ list: opens while a mention is being typed and keeps focus in the text box. */
export function useMentions(input: RefObject<HTMLTextAreaElement | null>, draft: Draft, setDraft: Dispatch<SetStateAction<Draft>>) {
  const id = useId()
  /** Null while the list has no reason to show. */
  const [caret, setCaret] = useState<number | null>(null)
  /** Position of the @ the user closed the list for. */
  const [dismissed, setDismissed] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  const found = caret === null ? null : findQuery(draft, caret)
  const at = found && found.start !== dismissed ? found : null
  // Asked for before the first @, so the list is there at once.
  const search = useSearch(at?.query ?? '')
  const options = at && search.data ? matching(search.data, at.query) : []
  const current = Math.min(active, options.length - 1)
  const tracking = at !== null

  useEffect(() => {
    if (!tracking) return
    const onSelect = () => {
      const el = input.current
      if (!el || document.activeElement !== el) return
      const inside = el.selectionStart === el.selectionEnd && findQuery(draft, el.selectionStart) !== null
      setCaret((was) => (was === null || !inside ? null : el.selectionStart))
    }
    document.addEventListener('selectionchange', onSelect)
    return () => document.removeEventListener('selectionchange', onSelect)
  }, [tracking, input, draft])

  const pick = (ref: AssetRef) => {
    if (!at || !input.current) return
    const { insert, refs } = pickMention(draft, at, ref)
    setDraft((now) => ({ ...now, refs }))
    typeInto(input.current, at.start, at.end, insert)
    setCaret(null)
  }

  const onChange = (text: string, e: ChangeEvent<HTMLTextAreaElement>) => {
    const position = e.target.selectionStart
    if (findQuery({ ...draft, text }, position)?.start !== dismissed) setDismissed(null)
    setDraft((now) => ({ ...now, text }))
    setCaret(position)
    setActive(0)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const composing = e.nativeEvent.isComposing || e.keyCode === 229
    if (!at || composing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false
    const option = options[current]
    if (e.key === 'Escape') setDismissed(at.start)
    else if (!option) return false
    else if (e.key === 'ArrowDown') setActive((current + 1) % options.length)
    else if (e.key === 'ArrowUp') setActive((current - 1 + options.length) % options.length)
    else if (e.key === 'Enter' || e.key === 'Tab') pick(option)
    else return false
    e.preventDefault()
    return true
  }

  /** The @ button: opens the list where the caret is, or closes it. */
  const toggle = () => {
    const el = input.current
    if (!el) return
    if (at) {
      setDismissed(at.start)
      return
    }
    el.focus()
    setDismissed(null)
    const { selectionStart: start, selectionEnd: end, value } = el
    if (start === end && findQuery(draft, start)) setCaret(start)
    else typeInto(el, start, end, /\S$/.test(value.slice(0, start)) ? ' @' : '@')
  }

  const note = () => {
    if (!at || options.length > 0) return null
    if (search.error) return 'Couldn’t load the list. Keep typing to try again.'
    // An unknown name followed by a space is just text, so the list gets out of the way.
    return search.isFetching || /\s/.test(at.query) ? null : at.query ? `Nothing called “${at.query}”` : 'Nothing to mention yet'
  }

  return {
    id,
    options,
    current,
    note: note(),
    setActive,
    pick,
    toggle,
    onChange,
    onKeyDown,
    close: () => setCaret(null),
    inputProps: options.length > 0
      ? { role: 'combobox', 'aria-expanded': true, 'aria-haspopup': 'listbox', 'aria-autocomplete': 'list', 'aria-controls': `${id}-list`, 'aria-activedescendant': `${id}-${current}` }
      : {},
  }
}
