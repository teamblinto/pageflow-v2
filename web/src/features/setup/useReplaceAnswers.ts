import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/api'
import { keys } from '@/api/queries'
import { useConfirm } from '@/ui/Dialog'
import { wasEdited } from './answers'
import type { SetupDraft } from './useSetupDraft'

/** Asks before edited answers are replaced. Resolves false when they should stay. */
export function useReplaceAnswers(draft: SetupDraft): () => Promise<boolean> {
  const client = useQueryClient()
  const confirm = useConfirm()
  const { submissionId, answers, copying } = draft
  // What the client sent never changes.
  const original = { queryKey: keys.submission(submissionId ?? ''), queryFn: () => api.forms.submission(submissionId ?? ''), staleTime: Infinity }
  // Loaded before it is needed, so a choice doesn't wait for it.
  useQuery({ ...original, enabled: submissionId !== null && !copying })
  return async () => {
    if (copying || (submissionId === null && answers.length === 0)) return true
    // Without the original, nobody can tell whether something would be lost.
    const sent = submissionId === null ? null : await client.fetchQuery(original).catch(() => null)
    if (sent && !wasEdited(answers, sent)) return true
    return confirm(
      sent
        ? { title: 'Replace your edited answers?', body: `You changed the copy of ${sent.label}’s answers in this project. Those changes will be lost.`, confirmLabel: 'Replace' }
        : { title: 'Replace the details in this project?', body: 'The answers and details it has now will be lost.', confirmLabel: 'Replace' },
    )
  }
}
