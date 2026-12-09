import { ApiError, type FormDetail, type FormSchema } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { api } from '@/api'
import { keys, storeSaved } from '@/api/queries'
import { surviveLostAnswer } from '@/lib/lostAnswer'
import { onReconnect } from '@/lib/reconnect'
import { same } from '@/lib/same'
import { useToast } from '@/ui/Toast'
import { DraftStore } from './draftStore'
import { limitProblem } from './schema'

/** Drafts that are open, or were left before they could be saved. */
const drafts = new Map<string, DraftStore>()
onReconnect(() => {
  for (const [id, store] of drafts) void store.retry().then((saved) => saved && !store.watched && drafts.delete(id))
})

export function useDraft(form: FormDetail) {
  const { id } = form
  const client = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()
  const [store] = useState(() => {
    const open = drafts.get(id)
    if (open) return open
    const save = surviveLostAnswer({
      save: (rev, draft: FormSchema) => api.forms.saveDraft({ formId: id, rev, draft }),
      load: () => api.forms.get(id),
      has: (now, draft) => same(now.draft, draft),
    })
    return new DraftStore(form, async ({ rev, draft }) => {
      const problem = limitProblem(draft)
      if (problem) throw new ApiError('invalid', problem)
      const saved = await save(rev, draft)
      storeSaved(client, keys.form(id), saved)
      return saved
    })
  })
  /** Saves at once. If that fails after leaving, the edits wait here and the toast leads back. */
  const settle = useCallback(async () => {
    drafts.set(id, store)
    const saved = await store.flush()
    if (store.watched) return
    if (saved) drafts.delete(id)
    else
      toast({
        message: `Your changes to “${store.get().draft.title || 'Untitled form'}” aren’t saved yet.`,
        tone: 'error',
        action: { label: 'Open form', onClick: () => void navigate({ to: '/forms/$formId', params: { formId: id } }) },
      })
  }, [id, store, toast, navigate])

  useEffect(() => {
    drafts.set(id, store)
    // Coming back to edits that couldn’t be saved is a good moment to try again.
    if (store.get().status === 'failed') void store.flush()
    const warn = (e: BeforeUnloadEvent) => {
      if (store.get().status !== 'saved') e.preventDefault()
    }
    const hide = () => document.visibilityState === 'hidden' && void store.flush()
    window.addEventListener('beforeunload', warn)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('beforeunload', warn)
      document.removeEventListener('visibilitychange', hide)
      void settle()
    }
  }, [id, store, settle])
  useEffect(() => store.receive(form), [store, form])

  return { store, settle, ...useSyncExternalStore(store.subscribe, store.get) }
}
