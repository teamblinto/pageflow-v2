import type { TemplateSummary } from '@pageflow/shared'
import { useNavigate } from '@tanstack/react-router'
import { useRef } from 'react'
import { api } from '@/api'
import { useAction, useWorkspace } from '@/api/queries'
import { useConfirm } from '@/ui/Dialog'
import { useToast } from '@/ui/Toast'

/** Duplicate and delete, the same from the library and the template's own page. */
export function useTemplateActions(onRemoved: () => void) {
  const navigate = useNavigate()
  const confirm = useConfirm()
  const toast = useToast()
  const restore = useAction((id: string) => api.trash.restore('template', id), { success: 'Template restored' })
  const duplicate = useAction((template: TemplateSummary) => api.templates.duplicate(template.id), {
    onSuccess: (copy) =>
      toast({
        message: `“${copy.name}” is ready to edit`,
        action: { label: 'Open', onClick: () => void navigate({ to: '/templates/$templateId', params: { templateId: copy.id } }) },
      }),
  })
  const remove = useAction((template: TemplateSummary) => api.templates.remove(template.id), {
    onSuccess: (_, template) => {
      onRemoved()
      toast({ message: `“${template.name}” moved to trash`, action: { label: 'Undo', onClick: () => restore.mutate(template.id) } })
    },
  })
  return {
    duplicate: (template: TemplateSummary) => duplicate.mutate(template),
    remove: async (template: TemplateSummary) => {
      const used = template.projectCount > 0 ? ' Projects already using it keep working.' : ''
      const ok = await confirm({ title: `Delete “${template.name}”?`, body: `It stays in the trash for 30 days.${used}`, confirmLabel: 'Delete', danger: true })
      if (ok) remove.mutate(template)
    },
  }
}

/** Starts a project with this version already chosen. */
export function useStartProject() {
  const navigate = useNavigate()
  const workspace = useWorkspace()
  // Trying again after a failure continues with the same project.
  const started = useRef<string | null>(null)
  return useAction(
    async (versionId: string) => {
      started.current ??= (await api.projects.create({ prompt: workspace.data?.defaultPrompt ?? '' })).id
      return api.projects.updateDraft(started.current, { templateVersionId: versionId })
    },
    { onSuccess: (project) => void navigate({ to: '/projects/$projectId/setup', params: { projectId: project.id } }) },
  )
}
