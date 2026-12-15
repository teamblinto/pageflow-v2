import type { Id, RoadmapItem, RoadmapPhase, RoadmapStatus } from '@pageflow/shared'
import { useEffect, useRef } from 'react'
import { api } from '@/api'
import { keys, queryClient, useAction } from '@/api/queries'
import { useConfirm } from '@/ui/Dialog'
import { plural } from '@/lib/format'

/** Shows the roadmap a change returned, without waiting for a refetch. One that is under way could bring back older data. */
export function showRoadmap(next: RoadmapPhase[]): void {
  void queryClient.cancelQueries({ queryKey: keys.roadmap })
  queryClient.setQueryData(keys.roadmap, next)
}
export const optionsId = (id: Id) => `options-${id}`
/** Moving or deleting something can take the focused button off the page. */
function refocus(id: Id): void {
  if (document.activeElement && document.activeElement !== document.body) return
  const next = document.getElementById(optionsId(id)) ?? document.getElementById('roadmap-title')
  next?.focus()
}

/** What the owner can do from a menu. `shown` is the roadmap on screen. */
export function useRoadmapActions(shown: RoadmapPhase[] | undefined) {
  const confirm = useConfirm()
  const changed = useRef<Id | null>(null)
  // Only once the change is drawn is it known where the button went.
  useEffect(() => {
    if (changed.current) refocus(changed.current)
    changed.current = null
  }, [shown])
  const { mutate } = useAction(({ run }: { id: Id; run: () => Promise<RoadmapPhase[]> }) => run(), {
    onSuccess: (next, { id }) => {
      changed.current = id
      showRoadmap(next)
    },
  })
  return {
    setStatus: (id: Id, status: RoadmapStatus) => mutate({ id, run: () => api.roadmap.updateItem(id, { status }) }),
    moveItem: (id: Id, to: number) => mutate({ id, run: () => api.roadmap.moveItem(id, to) }),
    movePhase: (id: Id, to: number) => mutate({ id, run: () => api.roadmap.movePhase(id, to) }),
    async removeItem(item: RoadmapItem) {
      if (await confirm({ title: `Delete “${item.title}”?`, body: 'Its description and steps are deleted too. This can’t be undone.', confirmLabel: 'Delete', danger: true }))
        mutate({ id: item.id, run: () => api.roadmap.removeItem(item.id) })
    },
    async removePhase(phase: RoadmapPhase) {
      const body = phase.items.length === 0 ? 'This can’t be undone.' : `Its ${plural(phase.items.length, 'item')} and all their steps are deleted too. This can’t be undone.`
      if (await confirm({ title: `Delete “${phase.title}”?`, body, confirmLabel: 'Delete', danger: true })) mutate({ id: phase.id, run: () => api.roadmap.removePhase(phase.id) })
    },
  }
}
export type RoadmapActions = ReturnType<typeof useRoadmapActions>
