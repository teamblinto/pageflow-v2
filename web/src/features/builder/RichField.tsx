import { Bold, Italic, Link as LinkIcon } from 'lucide-react'
import { use, useEffect, useId, useRef, useState } from 'react'
import { isSubmitKey } from '@/lib/keys'
import { Button, IconButton } from '@/ui/Button'
import { Field, Input } from '@/ui/Field'
import css from './content.module.css'
import { BAD_LINK, Counter, EditingPaused, MAX_LINK, toHref, type FieldProps } from './fields'
import { cleanInline, inlineHtml } from './inlineHtml'

const textLength = (html: string) => (cleanInline(html).textContent ?? '').trim().length

/** Text with bold, italic and links, which is all a page allows inside a paragraph. */
export function RichField({ def, value, onChange, error }: FieldProps<string>) {
  const id = useId()
  const paused = use(EditingPaused)
  const box = useRef<HTMLDivElement>(null)
  const shown = useRef<string | null>(null)
  const selection = useRef<Range | null>(null)
  const [linking, setLinking] = useState<string | null>(null)
  const [badLink, setBadLink] = useState(false)

  // Only outside changes are written back, so typing never moves the caret.
  useEffect(() => {
    if (!box.current || shown.current === value) return
    shown.current = value
    box.current.replaceChildren(cleanInline(value))
  }, [value])

  const read = () => {
    const next = inlineHtml(box.current?.innerHTML ?? '')
    shown.current = next
    onChange(next)
  }
  const run = (command: string, argument?: string) => {
    box.current?.focus()
    // Deprecated but still the only built-in way to format a selection with undo.
    document.execCommand(command, false, argument)
    read()
  }
  const openLink = () => {
    const current = getSelection()
    if (!current?.rangeCount || !box.current?.contains(current.anchorNode)) return
    selection.current = current.getRangeAt(0).cloneRange()
    const parent = current.anchorNode instanceof Element ? current.anchorNode : current.anchorNode?.parentElement
    setLinking(parent?.closest('a')?.getAttribute('href') ?? '')
  }
  const closeLink = () => {
    setLinking(null)
    setBadLink(false)
    box.current?.focus()
    if (selection.current) {
      getSelection()?.removeAllRanges()
      getSelection()?.addRange(selection.current)
    }
  }
  const applyLink = () => {
    const href = toHref(linking ?? '')
    if (href === null) return setBadLink(true)
    closeLink()
    if (href === '#') run('unlink')
    else run('createLink', href)
  }
  return (
    <div className={css.field}>
      <p id={`${id}-label`} className={css.richLabel}>{def.label}</p>
      <div className={css.rich} data-invalid={error ? true : undefined}>
        <div
          ref={box}
          role="textbox"
          tabIndex={0}
          contentEditable={!paused}
          aria-multiline
          aria-disabled={paused || undefined}
          aria-labelledby={`${id}-label`}
          aria-describedby={error ? `${id}-error` : undefined}
          aria-invalid={error ? true : undefined}
          suppressContentEditableWarning
          onInput={read}
          onPaste={(e) => {
            e.preventDefault()
            run('insertText', e.clipboardData.getData('text/plain'))
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
            e.preventDefault()
            run('insertLineBreak')
          }}
        />
        {/* Keeps the selection while a button is pressed. */}
        <div role="toolbar" aria-label={`Format ${def.label.toLowerCase()}`} className={css.richTools} onMouseDown={(e) => e.preventDefault()}>
          <IconButton label="Bold" size="sm" onClick={() => run('bold')}><Bold size={15} aria-hidden /></IconButton>
          <IconButton label="Italic" size="sm" onClick={() => run('italic')}><Italic size={15} aria-hidden /></IconButton>
          <IconButton label="Link" size="sm" onClick={openLink}><LinkIcon size={15} aria-hidden /></IconButton>
        </div>
      </div>
      {linking !== null && (
        <div className={css.richLink}>
          <Field label="Link address" hideLabel error={badLink ? BAD_LINK : undefined}>
            {(p) => (
              // Opened by the person, right where they are working.
              // eslint-disable-next-line jsx-a11y/no-autofocus
              <Input {...p} autoFocus maxLength={MAX_LINK} placeholder="https://, or empty to remove" value={linking} onChange={(e) => { setLinking(e.target.value); setBadLink(false) }} onKeyDown={(e) => {
                if (!isSubmitKey(e) && e.key !== 'Escape') return
                // Focus moves to the text, where the same Enter would replace the selected words.
                e.preventDefault()
                if (e.key === 'Escape') closeLink()
                else applyLink()
              }} />
            )}
          </Field>
          <Button onClick={applyLink}>Apply</Button>
        </div>
      )}
      <Counter length={textLength(value)} max={def.maxLength} />
      {error && <p id={`${id}-error`} role="alert" className={css.problem}>{error}</p>}
    </div>
  )
}
