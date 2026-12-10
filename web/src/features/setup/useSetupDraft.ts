import { ApiError, type BriefAnswer, type Id, type ProjectDetail, type ProjectDraftPatch } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useBlocker } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/api'
import { keys, storeSaved } from '@/api/queries'
import { onReconnect } from '@/lib/reconnect'
import { mergeDraft, type AnswersBase } from './mergeDraft'

const DELAY = 600
/** Two people typing at the same time meet more than once. */
const ATTEMPTS = 5

export interface SetupDraft {
  name: string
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
  const base = useRef<AnswersBase | null>(null)
  const saved = useRef(project)
  const queue = useRef<Promise<boolean>>(Promise.resolve(true))
  const timer = useRef(0)

  /** The newest known state of the project, also after leaving the screen. */
  const latest = useCallback((): ProjectDetail => {
    const cached = client.getQueryData<ProjectDetail>(keys.project(id))
    return cached && cached.draftRev >= saved.current.draftRev ? cached : saved.current
  }, [client, id])
  const store = useCallback(
    (next: ProjectDraftPatch) => {
      if (!next.answers) base.current = null
      else base.current ??= latest().brief
      now.current = next
      setPending(next)
    },
    [latest],
  )
  const received = useCallback(
    (next: ProjectDetail) => {
      saved.current = next
      storeSaved(client, keys.project(id), next)
    },
    [client, id],
  )

  /** Sends what is unsaved. When somebody else saved first, puts it on top of theirs and tries again. */
  const send = useCallback(async () => {
    for (let attempt = 1; ; attempt++) {
      const sent = now.current
      if (Object.keys(sent).length === 0) return
      try {
        const next = await api.projects.updateDraft({ projectId: id, rev: latest().draftRev, patch: sent })
        received(next)
        // Answers typed since then were typed on top of these.
        base.current = next.brief
        store(Object.fromEntries(Object.entries(now.current).filter(([key, value]) => sent[key as keyof ProjectDraftPatch] !== value)))
        return
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== 'conflict' || attempt === ATTEMPTS) throw e
        const theirs = await api.projects.get(id)
        received(theirs)
        // Someone pressed Build. The new status sends this screen to the builder.
        if (theirs.status !== 'draft') throw e
        const merged = mergeDraft(now.current, base.current, theirs.brief)
        base.current = theirs.brief
        store(merged)
      }
    }
  }, [id, latest, received, store])

  const save = useCallback(
    (patch: ProjectDraftPatch = {}) => {
      clearTimeout(timer.current)
      store({ ...now.current, ...patch })
      // One at a time, so an older answer never replaces a newer one.
      queue.current = queue.current.then(async () => {
        if (Object.keys(now.current).length > 0) setStatus('saving')
        try {
          await send()
          setStatus('saved')
          return true
        } catch {
          setStatus('failed')
          return false
        }
      })
      return queue.current
    },
    [send, store],
  )
  const change = useCallback(
    (patch: ProjectDraftPatch) => {
      store({ ...now.current, ...patch })
      clearTimeout(timer.current)
      timer.current = window.setTimeout(() => void save(), DELAY)
    },
    [save, store],
  )
  const changeAnswers = useCallback((update: (answers: BriefAnswer[]) => BriefAnswer[]) => change({ answers: update(now.current.answers ?? latest().brief.answers) }), [change, latest])
  useEffect(
    () =>
      onReconnect(() => {
        // A save that is still running may have started before that.
        void queue.current.then(() => {
          if (Object.keys(now.current).length) void save()
        })
      }),
    [save],
  )
  // Leaving right after typing still saves.
  useEffect(() => () => {
    if (Object.keys(now.current).length) void save()
  }, [save])
  useBlocker({ shouldBlockFn: () => false, enableBeforeUnload: Object.keys(pending).length > 0 })

  const pick = <T,>(value: T | undefined, saved: T): T => (value === undefined ? saved : value)
  const templateVersionId = pick(pending.templateVersionId, project.templateVersion?.id ?? null)
  const formId = pick(pending.formId, brief.formId)
  // Another form takes the response with it.
  const submissionId = pick(pending.submissionId, formId === brief.formId ? brief.submissionId : null)
  return {
    name: pending.name ?? project.name,
    prompt: pending.prompt ?? brief.prompt,
    formId,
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
