import { ROADMAP_STATUSES, type RoadmapItem, type RoadmapPhase } from '@pageflow/shared'
import { ChevronRight } from 'lucide-react'
import { useId, useState } from 'react'
import { Status } from '@/ui/Feedback'
import { ItemDetails, Options, PlannedDate, ProgressBar } from './parts'
import { progressOf, shortTitle, STATUS } from './progress'
import css from './roadmap.module.css'
import type { ViewProps } from './RoadmapList'

/** One column for each status. Within a column, items keep the order of the list. */
export function RoadmapBoard({ phases, ...rest }: ViewProps) {
  const all = phases.flatMap((phase) => phase.items.map((item) => ({ item, phase })))
  return (
    <div className={css.board}>
      {ROADMAP_STATUSES.map((status) => {
        const cards = all.filter(({ item }) => item.status === status)
        return (
          <section key={status} aria-labelledby={`column-${status}`} className={css.column}>
            <header>
              <h2 id={`column-${status}`}>
                <Status tone={STATUS[status].tone}>{STATUS[status].label}</Status>
              </h2>
              <span className={css.count}>
                {cards.length}
                <span className="sr-only"> {cards.length === 1 ? 'item' : 'items'}</span>
              </span>
            </header>
            {cards.length === 0 ? (
              <p className={css.none}>No items</p>
            ) : (
              <ul>
                {cards.map(({ item, phase }) => (
                  <Card key={item.id} item={item} phase={phase} {...rest} />
                ))}
              </ul>
            )}
          </section>
        )
      })}
    </div>
  )
}

function Card({ item, phase, isOwner, actions, onEditItem }: Omit<ViewProps, 'phases'> & { item: RoadmapItem; phase: RoadmapPhase }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <li className={css.card}>
      <div className={css.cardHead}>
        <button type="button" className={css.toggle} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          <ChevronRight size={16} aria-hidden />
          {item.title}
        </button>
        {isOwner && (
          <Options
            id={item.id}
            title={item.title}
            status={{ value: item.status, onChange: (status) => actions.setStatus(item.id, status) }}
            editLabel="Edit"
            onEdit={() => onEditItem(item, phase)}
            onDelete={() => void actions.removeItem(item)}
          />
        )}
      </div>
      <ProgressBar label={`Progress of ${item.title}`} value={progressOf([item])} />
      <p className={css.cardFoot}>
        <span>{shortTitle(phase)}</span>
        <PlannedDate day={item.plannedDate} />
      </p>
      <div id={id} hidden={!open}>
        {open && <ItemDetails item={item} isOwner={isOwner} />}
      </div>
    </li>
  )
}
