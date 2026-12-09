import type { ProjectDetail, TemplateFiles, TemplateIssue } from '@pageflow/shared'
import { useBlocker, useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { BlockedDialog } from './BlockedDialog'
import { sameFiles } from './files'
import { useTemplateCheck } from './useTemplateCheck'
import { Workbench } from './Workbench'

/** Edits a copy of the template that only this project uses. Nothing is kept until it is saved. */
export function ProjectTemplateEditor({ project, initial }: { project: ProjectDetail; initial: TemplateFiles }) {
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [files, setFiles] = useState(initial)
  const [blocked, setBlocked] = useState<TemplateIssue[]>([])
  const [opened, setOpened] = useState<TemplateIssue | null>(null)
  const done = useRef(false)
  const check = useTemplateCheck(files)
  const changed = !sameFiles(files, initial)
  const target = { to: project.status === 'draft' ? '/projects/$projectId/setup' : '/projects/$projectId', params: { projectId: project.id } } as const

  useBlocker({
    enableBeforeUnload: () => changed && !done.current,
    shouldBlockFn: async () =>
      changed && !done.current && !(await confirm({ title: 'Leave without saving?', body: `Your changes to the template for ${project.name} will be lost.`, confirmLabel: 'Leave', danger: true })),
  })
  const save = useAction(() => api.templates.createProjectVersion(project.id, files), {
    success: `Template saved for ${project.name}`,
    onSuccess: () => {
      done.current = true
      void navigate(target)
    },
  })
  const start = useAction(check.findErrors, { onSuccess: (errors) => (errors.length ? setBlocked(errors) : save.mutate()) })

  const building = project.status === 'building'
  return (
    <>
      <Workbench
        title={`Template for ${project.name}`}
        subtitle={building ? 'You can save when the build has finished.' : `${changed ? 'Not saved yet' : 'No changes yet'}. Edits apply to this project only.`}
        back={{ link: target, label: `Back to ${project.name}` }}
        actions={
          <Button variant="primary" disabled={building || !changed} loading={start.isPending || save.isPending} onClick={() => start.mutate()}>
            Save for this project
          </Button>
        }
        initial={initial}
        files={files}
        onChange={setFiles}
        check={check}
        opened={opened}
      />
      {blocked.length > 0 && (
        <BlockedDialog
          errors={blocked}
          action="save"
          onClose={() => setBlocked([])}
          onOpen={(issue) => {
            setBlocked([])
            setOpened({ ...issue })
          }}
        />
      )}
    </>
  )
}
