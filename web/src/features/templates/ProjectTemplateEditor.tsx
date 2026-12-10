import { ApiError, type ProjectDetail, type TemplateIssue, type TemplateVersion } from '@pageflow/shared'
import { useBlocker, useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { Notice } from '@/ui/Feedback'
import { useToast } from '@/ui/Toast'
import { BlockedDialog } from './BlockedDialog'
import { sameFiles } from './files'
import css from './templates.module.css'
import { useTemplateCheck } from './useTemplateCheck'
import { Workbench } from './Workbench'

interface ProjectTemplateEditorProps {
  project: ProjectDetail
  /** The version that was opened. */
  base: TemplateVersion
  /** Opens the version somebody else saved instead. */
  onReplaced: (version: TemplateVersion) => void
}
/** Edits a copy of the template that only this project uses. Nothing is kept until it is saved. */
export function ProjectTemplateEditor({ project, base, onReplaced }: ProjectTemplateEditorProps) {
  const initial = base.files
  const toast = useToast()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [files, setFiles] = useState(initial)
  const [blocked, setBlocked] = useState<TemplateIssue[]>([])
  const [opened, setOpened] = useState<TemplateIssue | null>(null)
  /** Saved by somebody else since this one was opened. */
  const [newer, setNewer] = useState<TemplateVersion | null>(null)
  const done = useRef(false)
  const check = useTemplateCheck(files)
  const changed = !sameFiles(files, initial)
  const target = { to: project.status === 'draft' ? '/projects/$projectId/setup' : '/projects/$projectId', params: { projectId: project.id } } as const

  useBlocker({
    enableBeforeUnload: () => changed && !done.current,
    shouldBlockFn: async () =>
      changed && !done.current && !(await confirm({ title: 'Leave without saving?', body: `Your changes to the template for ${project.name} will be lost.`, confirmLabel: 'Leave', danger: true })),
  })
  /** Resolves to the version that is in the way, if any. `over` is the one these files replace. */
  const store = async (over: TemplateVersion): Promise<TemplateVersion | null> => {
    try {
      await api.templates.createProjectVersion({ projectId: project.id, baseVersionId: over.id, files })
      return null
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'conflict') throw error
      const { templateVersion: now } = await api.projects.get(project.id)
      if (!now || now.id === over.id) throw error
      // An earlier try arrived, and only its answer got lost.
      return now.projectId === project.id && sameFiles(now.files, files) ? null : now
    }
  }
  const save = useAction(store, {
    onSuccess: (inTheWay) => {
      setNewer(inTheWay)
      if (inTheWay) return
      toast({ message: `Template saved for ${project.name}` })
      done.current = true
      void navigate(target)
    },
  })
  const start = useAction(async (_over: TemplateVersion) => check.findErrors(), { onSuccess: (errors, over) => (errors.length ? setBlocked(errors) : save.mutate(over)) })
  const saving = start.isPending || save.isPending

  const building = project.status === 'building'
  return (
    <>
      <Workbench
        title={`Template for ${project.name}`}
        subtitle={building ? 'You can save when the build has finished.' : `${changed ? 'Not saved yet' : 'No changes yet'}. Edits apply to this project only.`}
        back={{ link: target, label: `Back to ${project.name}` }}
        notice={
          newer && (
            <Notice
              tone="danger"
              action={
                <div className={css.noticeActions}>
                  <Button size="sm" disabled={building} loading={saving} onClick={() => start.mutate(newer)}>Keep mine</Button>
                  <Button size="sm" disabled={saving} onClick={() => onReplaced(newer)}>Load the latest</Button>
                </div>
              }
            >
              Someone else changed the template of this project while you were editing. Your version is still here, but it isn’t saved. Keeping it replaces theirs.
            </Notice>
          )
        }
        actions={
          <Button variant="primary" disabled={building || !changed} loading={saving} onClick={() => start.mutate(base)}>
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
