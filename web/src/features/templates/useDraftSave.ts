import { ApiError, type TemplateDetail, type TemplateFiles } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/api'
import { keys, storeSaved } from '@/api/queries'
import { surviveLostAnswer } from '@/lib/lostAnswer'
import { onReconnect } from '@/lib/reconnect'
import { sameFiles } from './files'

export type SaveStatus = 'saved' | 'waiting' | 'saving' | 'failed' | 'conflict'

/** Saves the draft shortly after typing stops, one request at a time. A conflict waits for a decision. */
export function useDraftSave(template: TemplateDetail, files: TemplateFiles) {
  const { id } = template
  const client = useQueryClient()
  const [saved, setSaved] = useState(files)
  const [store] = useState(() =>
    surviveLostAnswer({
      save: (rev, next: TemplateFiles) => api.templates.saveDraft({ templateId: id, rev, files: next }),
      load: async () => {
        const { draft, draftRev } = await api.templates.get(id)
        return { rev: draftRev, draft }
      },
      has: (now, sent) => now.draft !== null && sameFiles(now.draft.files, sent),
    }),
  )
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState<TemplateFiles | null>(null)
  const [conflict, setConflict] = useState(false)
  const [rev, setRev] = useState(template.draftRev)
  const latest = useRef(files)
  const stored = useRef({ files, rev: template.draftRev, conflict: false })
  const request = useRef<Promise<boolean> | null>(null)
  useEffect(() => {
    latest.current = files
  })

  /** Resolves true once the newest text is stored. */
  const flush = useCallback(async (): Promise<boolean> => {
    // Several may wait for the same save. Only one of them starts the next.
    while (request.current) await request.current
    const next = latest.current
    if (stored.current.conflict) return false
    if (next === stored.current.files) return true
    setSaving(true)
    const run = store(stored.current.rev, next).then(
      (detail) => {
        stored.current = { files: next, rev: detail.draftRev, conflict: false }
        setRev(detail.draftRev)
        setSaved(next)
        setFailed(null)
        // Opening the editor again must start from this text.
        storeSaved(client, keys.template(id), detail)
        return true
      },
      (error: unknown) => {
        stored.current.conflict = error instanceof ApiError && error.code === 'conflict'
        setConflict(stored.current.conflict)
        setFailed(next)
        return false
      },
    )
    request.current = run.finally(() => {
      request.current = null
      setSaving(false)
    })
    return request.current
  }, [client, id, store])

  /** Ends a conflict by saving this text over the other one. */
  const keepMine = async () => {
    const { draftRev } = await api.templates.get(id)
    stored.current = { ...stored.current, rev: draftRev, conflict: false }
    setRev(draftRev)
    setConflict(false)
    return flush()
  }

  const dirty = files !== saved
  // After a failure, wait for the next edit or an explicit retry.
  const due = dirty && !saving && !conflict && failed !== files
  useEffect(() => {
    if (!due) return
    const timer = setTimeout(() => void flush(), 800)
    return () => clearTimeout(timer)
  }, [due, files, flush])

  useEffect(() => onReconnect(() => void flush()), [flush])

  const status: SaveStatus = conflict ? 'conflict' : saving ? 'saving' : !dirty ? 'saved' : failed === files ? 'failed' : 'waiting'
  return { status, dirty, flush, keepMine, /** The draft this text is based on. */ rev }
}
