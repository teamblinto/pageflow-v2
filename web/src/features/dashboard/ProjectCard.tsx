import { MAX, type ProjectSummary, type SetupStep } from '@pageflow/shared'
import { Link } from '@tanstack/react-router'
import { Copy, Ellipsis, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button, IconButton } from '@/ui/Button'
import { Dialog, useConfirm } from '@/ui/Dialog'
import { Time } from '@/ui/Feedback'
import { Field, Input } from '@/ui/Field'
import { PageThumbnail } from '@/ui/PagePreview'
import { Menu } from '@/ui/Popover'
import { ProjectStatus } from '../builder/projectStatus'
import css from './dashboard.module.css'

const NEXT: Record<SetupStep, string> = { brief: 'Next, choose the client’s answers', template: 'Next, choose a template', review: 'Ready to review and build' }

export function ProjectCard({ project }: { project: ProjectSummary }) {
  const { id, name, clientName, status, publication, thumbnail } = project
  const confirm = useConfirm()
  const [renaming, setRenaming] = useState(false)
  const duplicate = useAction(() => api.projects.duplicate(id), { success: (copy) => `Created “${copy.name}”` })
  const remove = useAction(() => api.projects.remove(id), { success: `Deleted “${name}”` })
  const askToDelete = async () => {
    const ok = await confirm({
      title: `Delete “${name}”?`,
      body: `${publication ? 'Its published page goes offline immediately. ' : ''}You can restore the project from the trash for 30 days.`,
      confirmLabel: 'Delete project',
      danger: true,
    })
    if (ok) remove.mutate()
  }
  return (
    <li className={css.card} aria-busy={remove.isPending || undefined}>
      <div className={css.picture}>
        {thumbnail ? <PageThumbnail source={{ kind: 'project', projectId: id, rev: thumbnail.rev }} /> : <p className={css.placeholder}>{status === 'draft' ? NEXT[project.step] : status === 'building' ? 'Writing the first version' : 'The first version isn’t finished'}</p>}
      </div>
      <div className={css.cardHead}>
        <h3>
          <Link to={status === 'draft' ? '/projects/$projectId/setup' : '/projects/$projectId'} params={{ projectId: id }} className={css.cardLink}>
            {name}
          </Link>
        </h3>
        <Menu
          label={`Actions for ${name}`}
          trigger={(props) => <IconButton {...props} label={`Actions for ${name}`} size="sm" className={css.cardMenu}><Ellipsis size={17} aria-hidden /></IconButton>}
          items={[
            { label: 'Rename', icon: <Pencil size={16} aria-hidden />, onSelect: () => setRenaming(true) },
            { label: 'Duplicate', icon: <Copy size={16} aria-hidden />, onSelect: () => duplicate.mutate() },
            'separator',
            { label: 'Delete', icon: <Trash2 size={16} aria-hidden />, danger: true, onSelect: () => void askToDelete() },
          ]}
        />
      </div>
      <p className={css.meta}>
        <ProjectStatus project={project} />
        <span className="truncate">{clientName && clientName !== name ? <>{clientName}, </> : null}<Time iso={project.updatedAt} /></span>
      </p>
      <Dialog open={renaming} onClose={() => setRenaming(false)} title="Rename project" size="sm">
        <RenameForm id={id} name={name} onDone={() => setRenaming(false)} />
      </Dialog>
    </li>
  )
}

function RenameForm({ id, name, onDone }: { id: string; name: string; onDone: () => void }) {
  const [value, setValue] = useState(name)
  const rename = useAction(() => api.projects.rename(id, value), { onSuccess: onDone, onError: (e) => Boolean(e.fields['name']) })
  return (
    <form
      className={css.rename}
      onSubmit={(e) => {
        e.preventDefault()
        if (!rename.isPending) rename.mutate()
      }}
    >
      <Field label="Name" error={rename.error?.fields['name']}>
        {/* The dialog exists to edit this field. */}
        {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
        {(p) => <Input {...p} autoFocus maxLength={MAX.projectName} value={value} onChange={(e) => setValue(e.target.value)} onFocus={(e) => e.currentTarget.select()} />}
      </Field>
      <div className={css.renameActions}>
        <Button onClick={onDone}>Cancel</Button>
        <Button type="submit" variant="primary" loading={rename.isPending}>Rename</Button>
      </div>
    </form>
  )
}
