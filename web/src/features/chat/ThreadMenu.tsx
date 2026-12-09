import { MAX, type ThreadSummary } from '@pageflow/shared'
import { Ellipsis, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button, IconButton } from '@/ui/Button'
import { Dialog, useConfirm } from '@/ui/Dialog'
import { Field, Input } from '@/ui/Field'
import { Menu } from '@/ui/Popover'
import css from './chatPage.module.css'

type Named = Pick<ThreadSummary, 'id' | 'title'>

export function ThreadMenu({ thread, onDeleted, className }: { thread: Named; onDeleted: () => void; className?: string | undefined }) {
  const [renaming, setRenaming] = useState(false)
  const confirm = useConfirm()
  const remove = useAction(api.threads.remove, { success: 'Chat deleted', onSuccess: onDeleted })
  const askToDelete = async () => {
    const ok = await confirm({ title: `Delete “${thread.title}”?`, body: 'This can’t be undone. Projects, forms and pages you changed from this chat stay as they are.', confirmLabel: 'Delete chat', danger: true })
    if (ok) remove.mutate(thread.id)
  }
  return (
    <>
      <Menu
        label="Chat options"
        trigger={(props) => (
          <IconButton {...props} label={`Options for ${thread.title}`} size="sm" className={className} loading={remove.isPending}>
            <Ellipsis size={16} aria-hidden />
          </IconButton>
        )}
        items={[
          { label: 'Rename', icon: <Pencil size={16} aria-hidden />, onSelect: () => setRenaming(true) },
          { label: 'Delete', icon: <Trash2 size={16} aria-hidden />, danger: true, onSelect: () => void askToDelete() },
        ]}
      />
      <Dialog open={renaming} onClose={() => setRenaming(false)} title="Rename chat" size="sm">
        <RenameForm thread={thread} onDone={() => setRenaming(false)} />
      </Dialog>
    </>
  )
}

function RenameForm({ thread, onDone }: { thread: Named; onDone: () => void }) {
  const [title, setTitle] = useState(thread.title)
  const [error, setError] = useState<string | null>(null)
  const rename = useAction((next: string) => api.threads.rename(thread.id, next), { onSuccess: onDone })
  return (
    <form
      className={css.rename}
      onSubmit={(e) => {
        e.preventDefault()
        const next = title.trim()
        if (!next) setError('Enter a name.')
        else if (next === thread.title) onDone()
        else if (!rename.isPending) rename.mutate(next)
      }}
    >
      <Field label="Name" error={error}>
        {(p) => (
          // Opening this dialog is a request to type.
          // eslint-disable-next-line jsx-a11y/no-autofocus
          <Input {...p} autoFocus maxLength={MAX.chatTitle} value={title} onFocus={(e) => e.target.select()} onChange={(e) => { setTitle(e.target.value); setError(null) }} />
        )}
      </Field>
      <div>
        <Button onClick={onDone}>Cancel</Button>
        <Button type="submit" variant="primary" loading={rename.isPending}>Save</Button>
      </div>
    </form>
  )
}
