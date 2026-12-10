import { ApiError, isImage, isLink, isSafeLink, MAX, type ImageValue, type ScalarSlotValue, type SlotDef } from '@pageflow/shared'
import { createContext, use, useEffect, useId, useRef, useState } from 'react'
import { api } from '@/api'
import { IMAGE_TYPES, imageProblem, MAX_IMAGE_LABEL } from '@/lib/images'
import { isSubmitKey } from '@/lib/keys'
import { Button } from '@/ui/Button'
import { Field, Input, Textarea } from '@/ui/Field'
import css from './content.module.css'
import { RichField } from './RichField'

/** A disabled fieldset covers form controls but not rich text. */
export const EditingPaused = createContext(false)
/** Tells the draft about text that only its field knows. */
export const HoldText = createContext<(field: string, wrong: boolean | null) => void>(() => undefined)

export interface FieldProps<T> {
  def: SlotDef
  value: T
  onChange: (value: T) => void
  error: string | undefined
}

/** Characters left, shown only once it matters. */
export function Counter({ length, max, id }: { length: number; max: number | undefined; id?: string }) {
  if (!max || length < max * 0.8) return null
  return (
    <span id={id} className={css.counter} data-over={length > max}>
      {length > max ? `${length - max} over` : `${max - length} left`}
    </span>
  )
}

function TextField({ def, value, onChange, error }: FieldProps<string>) {
  const id = useId()
  return (
    <div className={css.field}>
      <Field label={def.label} error={error}>
        {(p) => {
          const control = { ...p, value, 'aria-describedby': [p['aria-describedby'], def.maxLength && value.length >= def.maxLength * 0.8 && id].filter(Boolean).join(' ') || undefined }
          return (def.maxLength ?? 0) > 60 ? (
            // Page text is one paragraph, so Enter has nothing to add.
            <Textarea {...control} rows={2} onChange={(e) => onChange(e.target.value.replace(/\n+/g, ' '))} onKeyDown={(e) => isSubmitKey(e) && e.preventDefault()} />
          ) : (
            <Input {...control} onChange={(e) => onChange(e.target.value)} />
          )
        }}
      </Field>
      <Counter id={id} length={value.length} max={def.maxLength} />
    </div>
  )
}

/** Leaves room for the `https://` that `toHref` adds. */
export const MAX_LINK = MAX.linkAddress - 'https://'.length
export const BAD_LINK = 'Enter a web address, an email or a phone number.'
/** People type addresses the way they say them. Null when it can't be a link; an empty field links nowhere. */
export function toHref(text: string): string | null {
  const value = text.trim()
  if (!value) return '#'
  if (isSafeLink(value)) return value.startsWith('#') || (URL.canParse(value) && !/^(mailto|tel):$/i.test(value)) ? value : null
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(value)) return `mailto:${value}`
  if (/^\+?[\d\s()-]{6,}$/.test(value)) return `tel:${value.replace(/[^\d+]/g, '')}`
  return /^[\w-]+(\.[\w-]+)+([/?#]\S*)?$/.test(value) ? `https://${value}` : null
}

function LinkField({ def, value, onChange, error }: FieldProps<{ href: string }>) {
  // Half an address is never valid, so it is only kept once the field is left.
  const [typed, setTyped] = useState<string | null>(null)
  const [bad, setBad] = useState(false)
  const id = useId()
  const hold = use(HoldText)
  const wrong = typed === null ? null : bad
  useEffect(() => hold(id, wrong), [hold, id, wrong])
  useEffect(() => () => hold(id, null), [hold, id])
  const commit = () => {
    if (typed === null) return
    const href = toHref(typed)
    setBad(href === null)
    if (href === null) return
    setTyped(null)
    if (href !== value.href) onChange({ href })
  }
  const saved = value.href === '#' ? '' : value.href
  return (
    <Field label={def.label} error={bad ? BAD_LINK : error}>
      {(p) => <Input {...p} inputMode="url" autoComplete="off" spellCheck={false} maxLength={MAX_LINK} placeholder="https://, email or phone" value={typed ?? saved} onChange={(e) => { setTyped(e.target.value); setBad(false) }} onBlur={commit} onKeyDown={(e) => isSubmitKey(e) && commit()} />}
    </Field>
  )
}

function ImageField({ def, value, onChange, error }: FieldProps<ImageValue>) {
  const input = useRef<HTMLInputElement>(null)
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null })
  const problem = state.error ?? error
  // The alt text, or the item's place in a list, can change during an upload.
  const latest = useRef<{ value: ImageValue; onChange: (value: ImageValue) => void } | null>(null)
  useEffect(() => {
    latest.current = { value, onChange }
  })
  useEffect(() => () => {
    latest.current = null
  }, [])
  const upload = async (file: File) => {
    const refused = imageProblem(file)
    setState({ busy: !refused, error: refused })
    if (refused) return
    try {
      const { url } = await api.media.upload(file)
      latest.current?.onChange({ ...latest.current.value, src: url })
      setState({ busy: false, error: null })
    } catch (e) {
      setState({ busy: false, error: e instanceof ApiError ? e.message : 'The image didn’t upload. Try again.' })
    }
  }
  return (
    <fieldset className={css.image}>
      <legend>{def.label}</legend>
      <div className={css.imageRow}>
        <img src={value.src} alt="" />
        <Button size="sm" loading={state.busy} onClick={() => input.current?.click()}>
          {state.busy ? 'Uploading' : 'Replace'}<span className="sr-only"> {def.label}</span>
        </Button>
        <span className={css.limit}>Up to {MAX_IMAGE_LABEL}</span>
        <input
          ref={input}
          type="file"
          hidden
          accept={IMAGE_TYPES.join(',')}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void upload(file)
          }}
        />
      </div>
      {problem && <p role="alert" className={css.problem}>{problem}</p>}
      <Field label="Alt text" hint="What the image shows, for people who can’t see it.">
        {(p) => <Input {...p} maxLength={MAX.altText} value={value.alt} onChange={(e) => onChange({ ...value, alt: e.target.value })} />}
      </Field>
    </fieldset>
  )
}

/** The right control for one editable place. Lists have their own. */
export function ScalarField({ def, value, onChange, error }: FieldProps<ScalarSlotValue | undefined>) {
  if (def.type === 'image') return <ImageField def={def} value={isImage(value) ? value : { src: '', alt: '' }} onChange={onChange} error={error} />
  if (def.type === 'link') return <LinkField def={def} value={isLink(value) ? value : { href: '#' }} onChange={onChange} error={error} />
  const text = typeof value === 'string' ? value : ''
  return def.type === 'rich' ? <RichField def={def} value={text} onChange={onChange} error={error} /> : <TextField def={def} value={text} onChange={onChange} error={error} />
}
