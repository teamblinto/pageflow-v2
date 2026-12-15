import type { RoadmapItem, RoadmapPhase, RoadmapStatus } from '@pageflow/shared'
import type { Tone } from '@/ui/Feedback'

export const STATUS: Record<RoadmapStatus, { label: string; tone: Tone }> = {
  not_started: { label: 'Not started', tone: 'neutral' },
  design_preview: { label: 'Design preview', tone: 'accent' },
  in_progress: { label: 'In progress', tone: 'accent' },
  in_review: { label: 'In review', tone: 'warning' },
  complete: { label: 'Complete', tone: 'success' },
}

export interface Progress {
  done: number
  total: number
  percent: number
}
export function progressOf(items: Pick<RoadmapItem, 'steps'>[]): Progress {
  const steps = items.flatMap((item) => item.steps)
  const done = steps.filter((step) => step.done).length
  // Rounded down: 100% means that everything is finished.
  return { done, total: steps.length, percent: steps.length === 0 ? 0 : Math.floor((done / steps.length) * 100) }
}

/** “Phase 1: Redesign” is “Phase 1” where there is little room. */
export const shortTitle = (phase: RoadmapPhase) => phase.title.split(':')[0]!.trim() || phase.title
