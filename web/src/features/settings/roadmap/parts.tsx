import { ROADMAP_STATUSES, type RoadmapItem, type RoadmapStep } from '@pageflow/shared'
import { ArrowDown, ArrowUp, Ellipsis, Pencil, Trash2 } from 'lucide-react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { formatDay } from '@/lib/format'
import { IconButton } from '@/ui/Button'
import { Checkbox } from '@/ui/Field'
import { Menu, type MenuItem } from '@/ui/Popover'
import { STATUS, type Progress } from './progress'
import css from './roadmap.module.css'
import { optionsId, showRoadmap } from './useRoadmapActions'

export function ProgressBar({ label, value: { done, total, percent } }: { label: string; value: Progress }) {
  if (total === 0) return <p className={css.noSteps}>No steps yet</p>
  return (
    <div className={css.progress} data-done={done === total || undefined}>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`${done} of ${total} steps finished`}>
        <span style={{ width: `${percent}%` }} />
      </div>
      <p aria-hidden>
        <span>
          {done} of {total}
        </span>
        <span>{percent}%</span>
      </p>
    </div>
  )
}

export const PlannedDate = ({ day }: { day: string | null }) => (
  <span>
    <span className="sr-only">Planned date: </span>
    {day ? <time dateTime={day}>{formatDay(day)}</time> : 'To be confirmed'}
  </span>
)

/** Description and steps. Only the owner can tick them. */
export function ItemDetails({ item, isOwner }: { item: RoadmapItem; isOwner: boolean }) {
  return (
    <div className={css.details}>
      {item.description && <p>{item.description}</p>}
      {item.steps.length > 0 && (
        <ul className={css.steps} aria-label={`Steps of ${item.title}`}>
          {item.steps.map((step) => (
            <li key={step.id}>{isOwner ? <StepBox step={step} /> : <StepLine step={step} />}</li>
          ))}
        </ul>
      )}
      {!item.description && item.steps.length === 0 && <p>Nothing more is written down yet.</p>}
    </div>
  )
}
function StepBox({ step }: { step: RoadmapStep }) {
  const save = useAction((done: boolean) => api.roadmap.setStepDone(step.id, done), { onSuccess: showRoadmap })
  // The tick shows at once and goes back if it wasn't saved.
  return <Checkbox label={step.title} checked={save.isPending ? save.variables : step.done} onChange={(e) => !save.isPending && save.mutate(e.target.checked)} />
}
const StepLine = ({ step }: { step: RoadmapStep }) => (
  <span className={css.stepLine} data-done={step.done || undefined}>
    <span>
      <span className="sr-only">{step.done ? 'Finished: ' : 'Not finished: '}</span>
      {step.title}
    </span>
  </span>
)

interface OptionsProps {
  id: string
  title: string
  /** Where it is among its neighbours. Missing where the order can't be changed. */
  place?: { index: number; count: number; onMove: (to: number) => void }
  status?: { value: RoadmapItem['status']; onChange: (status: RoadmapItem['status']) => void }
  editLabel: string
  onEdit: () => void
  onDelete: () => void
}
export function Options({ id, title, place, status, editLabel, onEdit, onDelete }: OptionsProps) {
  const items: MenuItem[] = [
    { label: editLabel, icon: <Pencil size={16} aria-hidden />, onSelect: onEdit },
    ...(place
      ? [
          { label: 'Move up', icon: <ArrowUp size={16} aria-hidden />, disabled: place.index === 0, onSelect: () => place.onMove(place.index - 1) },
          { label: 'Move down', icon: <ArrowDown size={16} aria-hidden />, disabled: place.index === place.count - 1, onSelect: () => place.onMove(place.index + 1) },
        ]
      : []),
    ...(status ? ['separator' as const, ...ROADMAP_STATUSES.map((value) => ({ label: STATUS[value].label, selected: value === status.value, onSelect: () => value !== status.value && status.onChange(value) }))] : []),
    'separator',
    { label: 'Delete', icon: <Trash2 size={16} aria-hidden />, danger: true, onSelect: onDelete },
  ]
  return (
    <Menu
      label={`Options for ${title}`}
      items={items}
      trigger={(props) => (
        <IconButton {...props} id={optionsId(id)} size="sm" label={`Options for ${title}`}>
          <Ellipsis size={18} aria-hidden />
        </IconButton>
      )}
    />
  )
}
