import type { FieldType, FormField, FormSchema } from '@pageflow/shared'
import { GripVertical, Plus } from 'lucide-react'
import { useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { cx } from '@/lib/cx'
import { Button } from '@/ui/Button'
import { Menu } from '@/ui/Popover'
import { useToast } from '@/ui/Toast'
import type { DraftStore } from './draftStore'
import css from './editor.module.css'
import { QuestionEditor } from './QuestionEditor'
import { QuestionInput } from './QuestionInput'
import { QUESTION_TYPES, typeMenu } from './questionTypes'
import { copyField, insertField, moveField, newField, removeField, updateField, type Problem } from './schema'
import { useReorder } from './useReorder'

interface QuestionListProps {
  schema: FormSchema
  store: DraftStore
  /** Stores an edit made from a toast after this screen was left. */
  settle: () => Promise<void>
  problems: Problem[]
  activeId: string | null
  onActivate: (id: string | null) => void
}
const itemId = (id: string) => `edit-${id}`
export const questionItem = (id: string) => document.getElementById(itemId(id))
const nameOf = (field: FormField) => field.label.trim() || (field.type === 'section' ? 'Untitled section' : 'Untitled question')
const noUpload = () => Promise.reject(new Error('Files can’t be added in the editor'))

export function QuestionList({ schema, store, settle, problems, activeId, onActivate }: QuestionListProps) {
  const { fields } = schema
  const toast = useToast()
  const list = useRef<HTMLOListElement>(null)
  const addLast = useRef<HTMLDivElement>(null)
  const [message, setMessage] = useState('')

  const insert = (index: number, field: FormField) => {
    store.edit((d) => insertField(d, index, field))
    onActivate(field.id)
  }
  const move = (field: FormField, to: number) => {
    if (to < 0 || to >= fields.length || fields[to]?.id === field.id) return
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    flushSync(() => {
      store.edit((d) => moveField(d, field.id, to))
      setMessage(`${nameOf(field)} moved to ${to + 1} of ${fields.length}`)
    })
    // Moving a node drops its focus, and the button may have reached its end.
    const next = focused?.matches(':disabled') ? focused.parentElement?.querySelector<HTMLElement>('button:not(:disabled)') : focused
    if (next?.isConnected) next.focus({ preventScroll: true })
    void questionItem(field.id)?.scrollIntoView({ block: 'nearest' })
  }
  const remove = (field: FormField, index: number) => {
    flushSync(() => {
      store.edit((d) => removeField(d, field.id))
      onActivate(null)
    })
    const items = list.current?.querySelectorAll<HTMLElement>('[data-question] > button')
    const next = items?.[Math.min(index, items.length - 1)] ?? addLast.current?.querySelector('button')
    next?.focus()
    toast({
      message: `Deleted “${nameOf(field)}”`,
      action: {
        label: 'Undo',
        onClick: () => {
          store.edit((d) => insertField(d, Math.min(index, d.fields.length), field))
          if (store.watched) onActivate(field.id)
          else void settle()
        },
      },
    })
  }
  const { drag, handle } = useReorder(list, (id, gap) => {
    const from = fields.findIndex((f) => f.id === id)
    const field = fields[from]
    if (field) move(field, gap > from ? gap - 1 : gap)
  })
  const from = fields.findIndex((f) => f.id === drag?.id)
  const gap = drag && drag.gap !== from && drag.gap !== from + 1 ? drag.gap : null

  const onKeyDown = (e: KeyboardEvent, field: FormField, index: number) => {
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !(e.target instanceof HTMLSelectElement)) {
      e.preventDefault()
      move(field, index + (e.key === 'ArrowUp' ? -1 : 1))
    } else if (e.key === 'Escape' && activeId === field.id) {
      flushSync(() => onActivate(null))
      questionItem(field.id)?.querySelector('button')?.focus()
    }
  }
  return (
    <>
      <ol ref={list} className={css.questions} aria-label="Questions">
        {fields.map((field, i) => {
          const active = field.id === activeId
          const own = problems.filter((p) => p.fieldId === field.id).map((p) => p.message)
          const isLast = i === fields.length - 1
          return (
            <li key={field.id}>
              {/* Keys bubble up from the controls inside. */}
              {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
              <div
                id={itemId(field.id)}
                data-question
                className={cx(css.item, active && css.active, own.length > 0 && css.wrong, drag?.id === field.id && css.dragged, gap === i && css.dropBefore, gap === fields.length && isLast && css.dropAfter)}
                onKeyDown={(e) => onKeyDown(e, field, i)}
              >
                {active ? (
                  <QuestionEditor
                    field={field}
                    first={i === 0}
                    last={isLast}
                    problems={own}
                    onChange={(next) => store.edit((d) => updateField(d, next))}
                    onMove={(delta) => move(field, i + delta)}
                    onDuplicate={() => insert(i + 1, copyField(field))}
                    onDelete={() => remove(field, i)}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      className={css.open}
                      aria-label={`Edit ${nameOf(field)}, ${QUESTION_TYPES[field.type].label.toLowerCase()}${field.required ? ', required' : ''}`}
                      onClick={() => onActivate(field.id)}
                    />
                    <div inert className={css.shown}>
                      <QuestionInput field={{ ...field, label: nameOf(field) }} value={null} onChange={() => undefined} upload={noUpload} />
                      {own.map((text) => (
                        <p key={text} className={css.problem}>
                          {text}
                        </p>
                      ))}
                    </div>
                    <span className={css.grip} aria-hidden {...handle(field.id, i)}>
                      <GripVertical size={16} />
                    </span>
                  </>
                )}
              </div>
              {active && !isLast && <AddQuestion label="Add question here" onAdd={(type) => insert(i + 1, newField(type))} />}
            </li>
          )
        })}
      </ol>
      <div ref={addLast}>
        <AddQuestion label="Add question" onAdd={(type) => insert(fields.length, newField(type))} />
      </div>
      <p role="status" className="sr-only">
        {message}
      </p>
    </>
  )
}

const AddQuestion = ({ label, onAdd }: { label: string; onAdd: (type: FieldType) => void }) => (
  <Menu
    label="Type of question"
    align="start"
    items={typeMenu(onAdd)}
    trigger={(props) => (
      <Button {...props} className={css.add} icon={<Plus size={16} aria-hidden />}>
        {label}
      </Button>
    )}
  />
)
