import type { RoadmapItem, RoadmapPhase } from '@pageflow/shared'
import { ChevronRight, Plus } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { Button } from '@/ui/Button'
import { Status } from '@/ui/Feedback'
import { ItemDetails, Options, PlannedDate, ProgressBar } from './parts'
import { progressOf, STATUS } from './progress'
import css from './roadmap.module.css'
import type { RoadmapActions } from './useRoadmapActions'

export interface ViewProps {
  phases: RoadmapPhase[]
  isOwner: boolean
  actions: RoadmapActions
  onEditItem: (item: RoadmapItem, phase: RoadmapPhase) => void
}
interface ListProps extends ViewProps {
  onAddItem: (phase: RoadmapPhase) => void
  onEditPhase: (phase: RoadmapPhase) => void
}

export const RoadmapList = (props: ListProps) => (
  <div className={css.phases}>
    {props.phases.map((phase, index) => (
      <Phase key={phase.id} {...props} phase={phase} index={index} />
    ))}
  </div>
)

function Phase({ phase, index, phases, isOwner, actions, onAddItem, onEditItem, onEditPhase }: ListProps & { phase: RoadmapPhase; index: number }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className={css.phase}>
      <header>
        <h2 id={id}>{phase.title}</h2>
        {phase.items.length > 0 && <ProgressBar label={`Progress of ${phase.title}`} value={progressOf(phase.items)} />}
        {isOwner && (
          <Options
            id={phase.id}
            title={phase.title}
            place={{ index, count: phases.length, onMove: (to) => actions.movePhase(phase.id, to) }}
            editLabel="Rename"
            onEdit={() => onEditPhase(phase)}
            onDelete={() => void actions.removePhase(phase)}
          />
        )}
      </header>
      {phase.items.length === 0 ? (
        <p className={css.none}>Nothing is planned in this phase yet.</p>
      ) : (
        <ul className={css.rows}>
          {phase.items.map((item, i) => (
            <Row key={item.id} item={item} isOwner={isOwner}>
              {isOwner && (
                <Options
                  id={item.id}
                  title={item.title}
                  place={{ index: i, count: phase.items.length, onMove: (to) => actions.moveItem(item.id, to) }}
                  status={{ value: item.status, onChange: (status) => actions.setStatus(item.id, status) }}
                  editLabel="Edit"
                  onEdit={() => onEditItem(item, phase)}
                  onDelete={() => void actions.removeItem(item)}
                />
              )}
            </Row>
          ))}
        </ul>
      )}
      {isOwner && (
        <Button size="sm" variant="ghost" className={css.add} icon={<Plus size={16} aria-hidden />} aria-label={`Add item to ${phase.title}`} onClick={() => onAddItem(phase)}>
          Add item
        </Button>
      )}
    </section>
  )
}

function Row({ item, isOwner, children }: { item: RoadmapItem; isOwner: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const { label, tone } = STATUS[item.status]
  return (
    <li>
      <div className={css.row}>
        <button type="button" className={css.toggle} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          <ChevronRight size={16} aria-hidden />
          {item.title}
        </button>
        <p className={css.date}>
          <PlannedDate day={item.plannedDate} />
        </p>
        <div className={css.status}>
          <Status tone={tone}>{label}</Status>
        </div>
        <div className={css.bar}>
          <ProgressBar label={`Progress of ${item.title}`} value={progressOf([item])} />
        </div>
        {children && <div className={css.options}>{children}</div>}
      </div>
      <div id={id} hidden={!open}>
        {open && <ItemDetails item={item} isOwner={isOwner} />}
      </div>
    </li>
  )
}
