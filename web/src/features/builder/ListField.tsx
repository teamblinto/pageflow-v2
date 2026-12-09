import { slotText, type ContentIssue, type ListItemValue, type ScalarSlotValue, type SlotDef } from '@pageflow/shared'
import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button, IconButton } from '@/ui/Button'
import { useToast } from '@/ui/Toast'
import css from './content.module.css'
import { ScalarField } from './fields'

const emptyValue = (def: SlotDef, like: ScalarSlotValue | undefined): ScalarSlotValue => (def.type === 'image' ? (like ?? { src: '', alt: '' }) : def.type === 'link' ? { href: '#' } : '')
const isBlank = (item: ListItemValue) => Object.values(item).every((v) => typeof v !== 'string' || !v.trim())

interface ListFieldProps {
  def: SlotDef
  value: ListItemValue[]
  /** Starts from the newest items, which may be ahead of the ones on screen. */
  onChange: (update: (items: ListItemValue[]) => ListItemValue[]) => void
  issues: ContentIssue[]
}
let nextId = 0
export function ListField({ def, value: items, onChange, issues }: ListFieldProps) {
  const root = useRef<HTMLFieldSetElement>(null)
  const toast = useToast()
  const [said, say] = useState('')
  const fields = def.fields ?? []
  const min = def.minItems ?? 1
  const max = def.maxItems ?? 12
  // Items have no id of their own. These keep each field's state, such as an upload, with its item.
  const [ids, setIds] = useState<number[]>([])
  if (ids.length !== items.length) setIds(items.map((_, i) => ids[i] ?? ++nextId))
  const nameOf = (item: ListItemValue, i: number) => fields.map((f) => slotText(item[f.key])).find((t) => t.trim()) ?? `Item ${i + 1}`

  const focus = (selector: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(selector)?.focus())
  const move = (from: number, by: -1 | 1) => {
    const item = items[from]
    if (!item) return
    const to = from + by
    const swap = <T,>(all: T[]) => all.toSpliced(from, 1).toSpliced(to, 0, ...all.slice(from, from + 1))
    onChange(swap)
    setIds(swap)
    say(`${nameOf(item, from)} moved to position ${to + 1} of ${items.length}`)
    const atEdge = by < 0 ? to === 0 : to === items.length - 1
    focus(`[data-item="${to}"] [data-move="${(by < 0) !== atEdge ? 'up' : 'down'}"]`)
  }
  const remove = (index: number) => {
    const item = items[index]
    if (!item) return
    onChange((now) => now.toSpliced(index, 1))
    setIds((now) => now.toSpliced(index, 1))
    // Puts back one item, so anything typed since then stays.
    const undo = () => {
      onChange((now) => (now.length < max ? now.toSpliced(index, 0, item) : now))
      setIds((now) => (now.length < max ? now.toSpliced(index, 0, ++nextId) : now))
    }
    toast({ message: `Removed “${nameOf(item, index)}”`, action: { label: 'Undo', onClick: undo } })
    focus(`[data-item="${Math.min(index, items.length - 2)}"] input, [data-item="${Math.min(index, items.length - 2)}"] textarea`)
  }
  const add = () => {
    onChange((now) => [...now, Object.fromEntries(fields.map((f) => [f.key, emptyValue(f, now[0]?.[f.key])]))])
    focus(`[data-item="${items.length}"] input, [data-item="${items.length}"] textarea, [data-item="${items.length}"] [role="textbox"]`)
  }
  const errorAt = (path: string) => issues.find((i) => i.path === path)?.message

  return (
    <fieldset ref={root} className={css.list}>
      <legend>{def.label} <span className={css.listHint}>{min === max ? `Always ${max}` : `${min} to ${max}`}</span></legend>
      <ol>
        {items.map((item, i) => {
          const name = nameOf(item, i)
          const unfinished = isBlank(item)
          return (
            <li key={ids[i] ?? i} data-item={i}>
              <div className={css.itemHead}>
                <span>{i + 1}</span>
                <IconButton label={`Move ${name} up`} data-move="up" size="sm" disabled={i === 0} onClick={() => move(i, -1)}><ChevronUp size={16} aria-hidden /></IconButton>
                <IconButton label={`Move ${name} down`} data-move="down" size="sm" disabled={i === items.length - 1} onClick={() => move(i, 1)}><ChevronDown size={16} aria-hidden /></IconButton>
                <IconButton label={`Remove ${name}`} size="sm" disabled={items.length <= min} onClick={() => remove(i)}><Trash2 size={15} aria-hidden /></IconButton>
              </div>
              {fields.map((field) => (
                <ScalarField
                  key={field.key}
                  def={field}
                  value={item[field.key]}
                  error={unfinished ? undefined : errorAt(`${def.key}[${i}].${field.key}`)}
                  onChange={(v) => onChange((now) => now.map((it, n) => (n === i && v !== undefined ? { ...it, [field.key]: v } : it)))}
                />
              ))}
              {unfinished && <p className={css.listHint}>This list saves once you fill this in.</p>}
            </li>
          )
        })}
      </ol>
      <Button size="sm" icon={<Plus size={15} aria-hidden />} disabled={items.length >= max} onClick={add}>
        {items.length >= max ? `${max} is the most this template allows` : 'Add item'}<span className="sr-only"> to {def.label}</span>
      </Button>
      {errorAt(def.key) && <p role="alert" className={css.problem}>{errorAt(def.key)}</p>}
      <p className="sr-only" role="status">{said}</p>
    </fieldset>
  )
}
