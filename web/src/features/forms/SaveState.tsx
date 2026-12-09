import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button } from '@/ui/Button'
import { Notice } from '@/ui/Feedback'
import { useToast } from '@/ui/Toast'
import type { DraftState, DraftStore } from './draftStore'
import css from './editor.module.css'

/** One quiet word beside the form’s status. */
export function SaveState({ status, onRetry }: { status: DraftState['status']; onRetry: () => void }) {
  if (status === 'failed')
    return (
      <span>
        Not saved{' '}
        <button type="button" className="text-link" onClick={onRetry}>
          Retry
        </button>
      </span>
    )
  return <span>{status === 'conflict' ? 'Not saved' : status === 'saved' ? 'Saved' : 'Saving…'}</span>
}

/** What went wrong and the ways out. Edits stay on screen meanwhile. */
export function SaveProblem({ formId, store, status, error }: { formId: string; store: DraftStore } & Omit<DraftState, 'draft'>) {
  const toast = useToast()
  const latest = () => api.forms.get(formId)
  const load = useAction(latest, {
    onSuccess: (form) => {
      const mine = store.takeTheirs(form)
      toast({ message: 'Loaded the latest version', action: { label: 'Bring mine back', onClick: () => store.edit(() => mine) } })
    },
  })
  const keep = useAction(async () => store.keepMine(await latest()))
  if (status === 'failed') return <Notice tone="danger">Your latest changes are only on this screen. {error}</Notice>
  if (status !== 'conflict') return null
  return (
    <Notice
      tone="danger"
      action={
        <span className={css.buttons}>
          <Button size="sm" loading={keep.isPending} onClick={() => keep.mutate()}>
            Keep mine
          </Button>
          <Button size="sm" loading={load.isPending} onClick={() => load.mutate()}>
            Load the latest
          </Button>
        </span>
      }
    >
      Someone else changed this form while you were editing. Your version is still here, but it isn’t saved. Keeping it replaces theirs.
    </Notice>
  )
}
