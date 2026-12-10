import { MAX, type TemplateDetail, type TemplateFiles, type TemplateIssue } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useBlocker, useNavigate } from '@tanstack/react-router'
import { Ellipsis, Undo2 } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { api } from '@/api'
import { keys, storeSaved, useAction } from '@/api/queries'
import { Button, IconButton } from '@/ui/Button'
import { Dialog, useConfirm } from '@/ui/Dialog'
import { Notice } from '@/ui/Feedback'
import { Field, Textarea } from '@/ui/Field'
import { Menu } from '@/ui/Popover'
import { tooLong } from '../auth/validate'
import { BlockedDialog } from './BlockedDialog'
import { sameFiles } from './files'
import css from './templates.module.css'
import { useDraftSave, type SaveStatus } from './useDraftSave'
import { useTemplateCheck } from './useTemplateCheck'
import { Workbench } from './Workbench'

const STATUS: Record<SaveStatus, string> = { saved: 'Draft saved', waiting: 'Saving…', saving: 'Saving…', failed: 'Not saved', conflict: 'Not saved' }

interface DraftEditorProps {
  template: TemplateDetail
  /** The draft that was opened. */
  base: TemplateDetail
  initial: TemplateFiles
  /** Opens another draft instead: after discarding, or when somebody else's is newer. */
  onReplaced: (template: TemplateDetail) => void
}
/** Edits the shared template. Nothing changes for projects until a version is published. */
export function DraftEditor({ template, base, initial, onReplaced }: DraftEditorProps) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [files, setFiles] = useState(initial)
  const [publishing, setPublishing] = useState(false)
  const [blocked, setBlocked] = useState<TemplateIssue[]>([])
  const [opened, setOpened] = useState<TemplateIssue | null>(null)
  const check = useTemplateCheck(files)
  const save = useDraftSave(base, files)
  const { latest } = template
  const changed = !latest || !sameFiles(files, latest.files)

  // Somebody else saved, and there is nothing here to lose.
  const behind = template.draftRev > save.rev && save.status === 'saved'
  useEffect(() => {
    if (behind) onReplaced(template)
  }, [behind, onReplaced, template])
  const load = useAction(() => api.templates.get(template.id), {
    onSuccess: (next) => {
      storeSaved(client, keys.template(next.id), next)
      onReplaced(next)
    },
  })
  const keep = useAction(save.keepMine)

  useBlocker({
    enableBeforeUnload: () => save.dirty,
    shouldBlockFn: async () =>
      !(await save.flush()) && !(await confirm({ title: 'Leave without saving?', body: 'Your last changes aren’t saved and will be lost.', confirmLabel: 'Leave', danger: true })),
  })
  const discard = useAction(
    async () => {
      // A save still on its way would bring the draft back.
      await save.flush()
      return api.templates.discardDraft(template.id)
    },
    {
      success: 'Draft discarded',
      onSuccess: (next) => {
        storeSaved(client, keys.template(next.id), next)
        onReplaced(next)
      },
    },
  )

  const start = useAction(check.findErrors, { onSuccess: (errors) => (errors.length ? setBlocked(errors) : setPublishing(true)) })

  return (
    <>
      <Workbench
        title={template.name}
        subtitle={changed || save.status === 'failed' || save.status === 'conflict' ? STATUS[save.status] : `No changes since version ${latest?.number}`}
        back={{ link: { to: '/templates/$templateId', params: { templateId: template.id } }, label: `Back to ${template.name}` }}
        notice={
          save.status === 'conflict' ? (
            <Notice
              tone="danger"
              action={
                <div className={css.noticeActions}>
                  <Button size="sm" loading={keep.isPending} onClick={() => keep.mutate()}>Keep mine</Button>
                  <Button size="sm" loading={load.isPending} onClick={() => load.mutate()}>Load the latest</Button>
                </div>
              }
            >
              Someone else changed this template while you were editing. Your version is still here, but it isn’t saved. Keeping it replaces theirs.
            </Notice>
          ) : save.status === 'failed' && (
            <Notice tone="danger" action={<Button size="sm" onClick={() => void save.flush()}>Save again</Button>}>
              Your last changes aren’t saved. Check your connection.
            </Notice>
          )
        }
        actions={
          <>
            {latest && (
              <Menu
                label="Draft actions"
                trigger={(props) => (
                  <IconButton {...props} label="More">
                    <Ellipsis size={18} aria-hidden />
                  </IconButton>
                )}
                items={[
                  {
                    label: 'Discard draft',
                    hint: changed || template.draft ? `Go back to version ${latest.number}` : 'There is no draft',
                    icon: <Undo2 size={16} aria-hidden />,
                    danger: true,
                    disabled: !changed && !template.draft,
                    onSelect: () =>
                      void confirm({ title: 'Discard this draft?', body: `The code goes back to version ${latest.number}. This can’t be undone.`, confirmLabel: 'Discard draft', danger: true }).then((ok) => ok && discard.mutate()),
                  },
                ]}
              />
            )}
            <Button variant="primary" disabled={!changed} loading={start.isPending} onClick={() => start.mutate()}>
              Publish
            </Button>
          </>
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
          action="publish"
          onClose={() => setBlocked([])}
          onOpen={(issue) => {
            setBlocked([])
            setOpened({ ...issue })
          }}
        />
      )}
      {publishing && (
        <PublishDialog
          number={(latest?.number ?? 0) + 1}
          onClose={() => setPublishing(false)}
          publish={async (notes) => {
            if (!(await save.flush())) throw new Error('Draft not saved')
            return api.templates.publishVersion(template.id, notes)
          }}
          onPublished={() => void navigate({ to: '/templates/$templateId', params: { templateId: template.id } })}
        />
      )}
    </>
  )
}

interface PublishProps {
  number: number
  onClose: () => void
  publish: (notes: string) => Promise<TemplateDetail>
  onPublished: () => void
}
function PublishDialog({ number, onClose, publish, onPublished }: PublishProps) {
  const formId = useId()
  const [notes, setNotes] = useState(number === 1 ? 'First version.' : '')
  const problem = tooLong(notes, MAX.versionNotes)
  const action = useAction(publish, { success: `Version ${number} published`, onSuccess: onPublished, onError: () => true })
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Publish version ${number}`}
      description={number === 1 ? 'The team can then use this template in projects.' : 'New projects will use it. Existing projects keep the version they have.'}
      lightDismiss={false}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={action.isPending}>
            Publish version
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className={css.form}
        onSubmit={(e) => {
          e.preventDefault()
          if (!action.isPending && !problem) action.mutate(notes)
        }}
      >
        <Field label="What changed?" error={problem} optional>
          {(props) => (
            // The dialog opened to ask for this.
            // eslint-disable-next-line jsx-a11y/no-autofocus
            <Textarea {...props} autoFocus rows={3} placeholder="Added an optional questions section." value={notes} onChange={(e) => setNotes(e.target.value)} />
          )}
        </Field>
        {action.isError && <Notice tone="danger">The version wasn’t published. {action.error.message === 'Draft not saved' ? 'Your last changes couldn’t be saved. Check your connection and try again.' : action.error.message}</Notice>}
      </form>
    </Dialog>
  )
}
