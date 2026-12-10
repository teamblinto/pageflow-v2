import type { Id, ProjectDraftPatch } from '@pageflow/shared'
import { useNavigate } from '@tanstack/react-router'
import { useRef } from 'react'
import { api } from '@/api'
import { useAction, useWorkspace } from '@/api/queries'

/** Starts a project with a choice already made, and opens its setup. */
export function useStartProject() {
  const navigate = useNavigate()
  const workspace = useWorkspace()
  // Trying again after a failure continues with the same project.
  const started = useRef<Id | null>(null)
  return useAction(
    async (patch: ProjectDraftPatch) => {
      const { id, draftRev } = await (started.current ? api.projects.get(started.current) : api.projects.create({ prompt: workspace.data?.defaultPrompt ?? '' }))
      started.current = id
      return api.projects.updateDraft({ projectId: id, rev: draftRev, patch })
    },
    { onSuccess: (project) => void navigate({ to: '/projects/$projectId/setup', params: { projectId: project.id } }) },
  )
}
