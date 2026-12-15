import type { RoadmapItem, RoadmapPhase } from '@pageflow/shared'
import { useNavigate } from '@tanstack/react-router'
import { Columns3, List, Plus } from 'lucide-react'
import { useState } from 'react'
import { useRoadmap } from '@/api/queries'
import { useUser } from '@/app/AppShell'
import { Button } from '@/ui/Button'
import { EmptyState, Loaded } from '@/ui/Feedback'
import { Segmented } from '@/ui/Field'
import { RowsSkeleton } from '../RowsSkeleton'
import { ItemDialog } from './ItemDialog'
import { PhaseDialog } from './PhaseDialog'
import { RoadmapBoard } from './RoadmapBoard'
import { RoadmapList } from './RoadmapList'
import css from './roadmap.module.css'
import { useRoadmapActions } from './useRoadmapActions'

type View = 'list' | 'board'
type Editing = { kind: 'phase'; phase: RoadmapPhase | null } | { kind: 'item'; item: RoadmapItem | null; phaseId: string }

export default function RoadmapPage({ view }: { view: View }) {
  const isOwner = useUser().role === 'owner'
  const roadmap = useRoadmap()
  const navigate = useNavigate()
  const actions = useRoadmapActions(roadmap.data)
  const [editing, setEditing] = useState<Editing | null>(null)
  const close = () => setEditing(null)
  const onEditItem = (item: RoadmapItem, phase: RoadmapPhase) => setEditing({ kind: 'item', item, phaseId: phase.id })
  const addPhase = (
    <Button icon={<Plus size={16} aria-hidden />} onClick={() => setEditing({ kind: 'phase', phase: null })}>
      Add phase
    </Button>
  )
  return (
    <div className={css.roadmap}>
      <header className={css.head}>
        <div>
          {/* Focus comes here when what had it is gone. */}
          <h2 id="roadmap-title" tabIndex={-1}>
            What we plan to add to Pageflow
          </h2>
          <p>Progress is the share of steps that are finished.{!isOwner && ' Only the owner can change the roadmap.'}</p>
        </div>
        <Segmented
          label="View"
          value={view}
          onChange={(next) => void navigate({ to: '/settings/roadmap', search: next === 'board' ? { view: next } : {}, replace: true })}
          options={[
            { value: 'list', label: 'List', icon: <List size={15} aria-hidden /> },
            { value: 'board', label: 'Board', icon: <Columns3 size={15} aria-hidden /> },
          ]}
        />
      </header>
      <Loaded query={roadmap} loading={<RowsSkeleton count={6} />}>
        {(phases) => (
          <>
            {phases.length === 0 ? (
              <EmptyState title="Nothing is planned yet" action={isOwner && addPhase}>
                {isOwner ? 'Add a phase, then the items in it.' : 'The owner hasn’t added anything.'}
              </EmptyState>
            ) : view === 'board' ? (
              <RoadmapBoard phases={phases} isOwner={isOwner} actions={actions} onEditItem={onEditItem} />
            ) : (
              <>
                <RoadmapList
                  phases={phases}
                  isOwner={isOwner}
                  actions={actions}
                  onEditItem={onEditItem}
                  onAddItem={(phase) => setEditing({ kind: 'item', item: null, phaseId: phase.id })}
                  onEditPhase={(phase) => setEditing({ kind: 'phase', phase })}
                />
                {isOwner && <div>{addPhase}</div>}
              </>
            )}
            {editing?.kind === 'phase' && <PhaseDialog phase={editing.phase} onClose={close} />}
            {editing?.kind === 'item' && <ItemDialog item={editing.item} phaseId={editing.phaseId} phases={phases} onClose={close} />}
          </>
        )}
      </Loaded>
    </div>
  )
}
