import { MAX, ROADMAP_STATUSES, type RoadmapItem, type RoadmapItemInput, type RoadmapPhase, type RoadmapStatus } from '@pageflow/shared'
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button, IconButton } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { Field, Input, Select, Textarea } from '@/ui/Field'
import { useFieldErrors } from '../../auth/useFieldErrors'
import { tooLong } from '../../auth/validate'
import { STATUS } from './progress'
import css from './roadmap.module.css'
import { showRoadmap } from './useRoadmapActions'

/** `key` is only for this form: a new step has no id yet. */
type StepDraft = RoadmapItemInput['steps'][number] & { key: string }
let nextKey = 0
const draft = (id: string | null, title: string): StepDraft => ({ id, title, key: `step-${++nextKey}` })

interface ItemDialogProps {
  /** Null adds one. */
  item: RoadmapItem | null
  phaseId: string
  phases: RoadmapPhase[]
  onClose: () => void
}
export function ItemDialog({ item, phaseId, phases, onClose }: ItemDialogProps) {
  const formId = useId()
  const [value, setValue] = useState({
    phaseId,
    title: item?.title ?? '',
    description: item?.description ?? '',
    status: item?.status ?? 'not_started',
    plannedDate: item?.plannedDate ?? null,
  })
  const [steps, setSteps] = useState(() => item?.steps.map((step) => draft(step.id, step.title)) ?? [])
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const save = useAction((input: RoadmapItemInput) => (item ? api.roadmap.updateItem(item.id, input) : api.roadmap.addItem(input)), {
    onSuccess: (next) => {
      showRoadmap(next)
      onClose()
    },
    onError: fromServer,
  })
  const edit = (patch: Partial<typeof value>) => {
    setValue((now) => ({ ...now, ...patch }))
    Object.keys(patch).forEach(clear)
  }
  const submit = () => {
    if (save.isPending) return
    if (show({ title: value.title.trim() ? null : 'Enter a title.', description: tooLong(value.description, MAX.roadmapDescription) })) return
    // A step that was left empty was never meant to be one.
    save.mutate({ ...value, title: value.title.trim(), description: value.description.trim(), steps: steps.filter((s) => s.title.trim()).map(({ id, title }) => ({ id, title: title.trim() })) })
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title={item ? 'Edit item' : 'Add item'}
      lightDismiss={false}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>
            {item ? 'Save' : 'Add item'}
          </Button>
        </>
      }
    >
      <form
        ref={form}
        id={formId}
        noValidate
        className={css.form}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <Field label="Title" error={errors['title']} required>
          {/* It is the first thing to fill in. */}
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          {(control) => <Input {...control} autoFocus autoComplete="off" maxLength={MAX.roadmapTitle} value={value.title} onChange={(e) => edit({ title: e.target.value })} />}
        </Field>
        <Field label="Description" error={tooLong(value.description, MAX.roadmapDescription) ?? errors['description']} optional>
          {(control) => <Textarea {...control} autoComplete="off" value={value.description} onChange={(e) => edit({ description: e.target.value })} />}
        </Field>
        <div className={css.pair}>
          <Field label="Status">
            {(control) => (
              <Select {...control} value={value.status} onChange={(e) => edit({ status: e.target.value as RoadmapStatus })}>
                {ROADMAP_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {STATUS[status].label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Planned date" error={errors['plannedDate']} optional>
            {(control) => <Input {...control} type="date" max="9999-12-31" value={value.plannedDate ?? ''} onChange={(e) => edit({ plannedDate: e.target.value || null })} />}
          </Field>
        </div>
        <Field label="Phase">
          {(control) => (
            <Select {...control} value={value.phaseId} onChange={(e) => edit({ phaseId: e.target.value })}>
              {phases.map((phase) => (
                <option key={phase.id} value={phase.id}>
                  {phase.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <StepsField steps={steps} onChange={setSteps} />
        {errors['steps'] && <p role="alert">{errors['steps']}</p>}
      </form>
    </Dialog>
  )
}

function StepsField({ steps, onChange }: { steps: StepDraft[]; onChange: (steps: StepDraft[]) => void }) {
  const list = useRef<HTMLOListElement>(null)
  const add = useRef<HTMLButtonElement>(null)
  const inputs = () => list.current?.querySelectorAll('input')
  const update = (next: StepDraft[], focus: number) => {
    flushSync(() => onChange(next))
    const target = inputs()?.[Math.min(focus, next.length - 1)] ?? add.current
    target?.focus()
  }
  const insert = (at: number) => steps.length < MAX.roadmapSteps && update(steps.toSpliced(at, 0, draft(null, '')), at)
  const move = (from: number, to: number) => update(steps.toSpliced(from, 1).toSpliced(to, 0, steps[from]!), to)
  return (
    <fieldset className={css.stepsField}>
      <legend>Steps</legend>
      <p>Progress is the share of steps that are finished.</p>
      {steps.length > 0 && (
        <ol ref={list}>
          {steps.map((step, i) => (
            <li key={step.key}>
              <Input
                aria-label={`Step ${i + 1}`}
                autoComplete="off"
                maxLength={MAX.roadmapStep}
                value={step.title}
                onChange={(e) => onChange(steps.with(i, { ...step, title: e.target.value }))}
                onKeyDown={(e) => {
                  // Enter goes on to the next step instead of saving. While composing text it belongs to the keyboard.
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                  e.preventDefault()
                  if (step.title.trim()) insert(i + 1)
                }}
              />
              <IconButton size="sm" label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => move(i, i - 1)}>
                <ArrowUp size={16} aria-hidden />
              </IconButton>
              <IconButton size="sm" label={`Move step ${i + 1} down`} disabled={i === steps.length - 1} onClick={() => move(i, i + 1)}>
                <ArrowDown size={16} aria-hidden />
              </IconButton>
              <IconButton size="sm" label={`Delete step ${i + 1}`} onClick={() => update(steps.toSpliced(i, 1), i)}>
                <X size={16} aria-hidden />
              </IconButton>
            </li>
          ))}
        </ol>
      )}
      <Button ref={add} size="sm" icon={<Plus size={16} aria-hidden />} disabled={steps.length >= MAX.roadmapSteps} onClick={() => insert(steps.length)}>
        Add step
      </Button>
    </fieldset>
  )
}
