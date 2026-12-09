import { ApiError, type BriefAnswer, type Id, type ProjectDetail, type ProjectDraftPatch } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useBlocker } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/api'
import { keys } from '@/api/queries'

const DELAY = 600

export interface SetupDraft {
  prompt: string
  formId: Id | null
  submissionId: Id | null
  answers: BriefAnswer[]
  templateVersionId: Id | null
  /** A newly chosen response whose answers are still being copied. */
  copying: boolean
  status: 'saved' | 'saving' | 'failed'
  /** Saves after a short pause. For typing. */
  change: (patch: ProjectDraftPatch) => void
  /** Like `change`, starting from the newest answers instead of the ones on screen. */
  changeAnswers: (update: (answers: BriefAnswer[]) => BriefAnswer[]) => void
  /** Saves now, with anything typed before it. Resolves false when it didn't work. */
  save: (patch?: ProjectDraftPatch) => Promise<boolean>
}

/** Setup answers as one overlay on the saved project, so every choice shows at once and survives a failed save. */
export function useSetupDraft(project: ProjectDetail): SetupDraft {
  const client = useQueryClient()
  const { id, brief } = project
  const [pending, setPending] = useState<ProjectDraftPatch>({})
  const [status, setStatus] = useState<SetupDraft['status']>('saved')
  const now = useRef<ProjectDraftPatch>({})
  const queue = useRef<Promise<boolean>>(Promise.resolve(true))
  const timer = useRef(0)

  const store = useCallback((next: ProjectDraftPatch) => {
    now.current = next
    setPending(next)
  }, [])

  const save = useCallback(
    (patch: ProjectDraftPatch = {}) => {
      clearTimeout(timer.current)
      store({ ...now.current, ...patch })
      // One at a time, so an older answer never replaces a newer one.
      queue.current = queue.current.then(async () => {
        const sent = now.current
        if (Object.keys(sent).length === 0) return true
        setStatus('saving')
        try {
          client.setQueryData(keys.project(id), await api.projects.updateDraft(id, sent))
          const typedSince = Object.entries(now.current).filter(([key, value]) => sent[key as keyof ProjectDraftPatch] !== value)
          store(Object.fromEntries(typedSince))
          setStatus('saved')
          return true
        } catch (e) {
          if (!(e instanceof ApiError)) throw e
          // Someone else pressed Build. The fresh status sends this screen to the builder.
          if (e.code === 'conflict') void client.invalidateQueries({ queryKey: keys.project(id) })
          setStatus('failed')
          return false
        }
      })
      return queue.current
    },
    [client, id, store],
  )
  const change = useCallback(
    (patch: ProjectDraftPatch) => {
      store({ ...now.current, ...patch })
      clearTimeout(timer.current)
      timer.current = window.setTimeout(() => void save(), DELAY)
    },
    [save, store],
  )
  const changeAnswers = useCallback(
    (update: (answers: BriefAnswer[]) => BriefAnswer[]) => change({ answers: update(now.current.answers ?? client.getQueryData<ProjectDetail>(keys.project(id))?.brief.answers ?? []) }),
    [change, client, id],
  )
  // Leaving right after typing still saves.
  useEffect(() => () => {
    if (Object.keys(now.current).length) void save()
  }, [save])
  useBlocker({ shouldBlockFn: () => false, enableBeforeUnload: Object.keys(pending).length > 0 })

  const pick = <T,>(value: T | undefined, saved: T): T => (value === undefined ? saved : value)
  const templateVersionId = pick(pending.templateVersionId, project.templateVersion?.id ?? null)
  const submissionId = pick(pending.submissionId, brief.submissionId)
  return {
    prompt: pending.prompt ?? brief.prompt,
    formId: pick(pending.formId, brief.formId),
    submissionId,
    answers: pending.answers ?? (submissionId === null && brief.submissionId !== null ? [] : brief.answers),
    templateVersionId,
    copying: submissionId !== null && submissionId !== brief.submissionId,
    status: status === 'saved' && Object.keys(pending).length > 0 ? 'saving' : status,
    change,
    changeAnswers,
    save,
  }
}
