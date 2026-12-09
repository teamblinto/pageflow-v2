import { ApiError, isList, type ContentIssue, type ListItemValue, type PageContent, type ProjectDetail } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '@/api'
import { keys, storeSaved } from '@/api/queries'
import { surviveLostAnswer } from '@/lib/lostAnswer'
import { onReconnect } from '@/lib/reconnect'
import { same } from '@/lib/same'
import { applyEdits, checkEdits, collisions, describeEdits, hasEdits, mergeEdits, noEdits, withoutSaved, type Edits } from './edits'

/** The page as saved. Before the first write it is the template's own sample. */
export const contentOf = (project: ProjectDetail): PageContent | null => project.content ?? project.templateVersion?.sample ?? null

const DELAY = 700

export interface ContentDraft {
  /** The saved page with unsaved typing on top. */
  content: PageContent | null
  issues: ContentIssue[]
  /** A field has to be fixed before its text can be saved. */
  invalid: boolean
  status: 'saved' | 'unsaved' | 'saving' | 'failed' | 'collision'
  error: string | null
  change: (patch: Partial<Edits>) => void
  /** Like `change` for one list, starting from its newest items. */
  changeList: (slot: string, update: (items: ListItemValue[]) => ListItemValue[]) => void
  /** For a field that keeps text to itself until it is complete: whether that is wrong, or null when there is none. */
  hold: (field: string, wrong: boolean | null) => void
  /** Saves now. Resolves false when something is still unsaved. */
  flush: () => Promise<boolean>
  /** After a collision: save my text over theirs, or drop it. */
  keepMine: () => void
  useTheirs: () => void
}

/**
 * Autosave for manual edits. `paused` holds saving back while the AI writes, so
 * neither side overwrites the other; typed text stays on screen meanwhile.
 */
export function useContentDraft(project: ProjectDetail, paused: boolean): ContentDraft {
  const client = useQueryClient()
  const { id } = project
  const [edits, setEdits] = useState(noEdits)
  const [base, setBase] = useState<PageContent | null>(null)
  const [issues, setIssues] = useState<ContentIssue[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [held, setHeld] = useState<ReadonlyMap<string, boolean>>(new Map())

  // The async save reads these; state only drives what is shown.
  const [update] = useState(() =>
    surviveLostAnswer({
      save: (rev, page: { content: PageContent; summary: string }) => api.projects.updateContent({ projectId: id, rev, ...page }),
      load: () => api.projects.get(id),
      has: (saved, page) => same(saved.content, page.content),
    }),
  )
  const now = useRef({ edits: noEdits, base: null as PageContent | null, paused, held })
  const running = useRef<Promise<boolean> | null>(null)
  const timer = useRef(0)
  useEffect(() => {
    now.current.paused = paused
  }, [paused])

  const store = useCallback((next: Edits, nextBase: PageContent | null) => {
    now.current.edits = next
    now.current.base = hasEdits(next) ? nextBase : null
    setEdits(next)
    setBase(now.current.base)
  }, [])

  const hold = useCallback((field: string, wrong: boolean | null) => {
    if ((now.current.held.get(field) ?? null) === wrong) return
    const next = new Map(now.current.held)
    if (wrong === null) next.delete(field)
    else next.set(field, wrong)
    now.current.held = next
    setHeld(next)
  }, [])

  const save = useCallback(async (): Promise<boolean> => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { edits: pending, base: from, paused: held } = now.current
      if (!hasEdits(pending)) return true
      const latest = client.getQueryData<ProjectDetail>(keys.project(id))
      const saved = latest && contentOf(latest)
      const manifest = latest?.templateVersion?.manifest
      if (held || !saved || !manifest || latest.status === 'building') return false
      if (from && collisions(pending, from, saved).length) return false
      const { issues: found, valid } = checkEdits(manifest, saved, pending)
      setIssues(found)
      if (!hasEdits(valid)) return false
      try {
        const next = await update(latest.rev, { content: applyEdits(saved, valid), summary: describeEdits(manifest, valid) })
        storeSaved(client, keys.project(id), next)
        setError(null)
        store(withoutSaved(now.current.edits, valid), next.content)
      } catch (e) {
        if (!(e instanceof ApiError) || e.code !== 'conflict') {
          setError(e instanceof ApiError ? e.message : 'Something went wrong.')
          // The screen asks again and says that the project was deleted.
          if (e instanceof ApiError && e.code === 'not_found') void client.invalidateQueries({ queryKey: keys.project(id), exact: true })
          return false
        }
        // Someone saved first. Look at their version, then try again on top of it.
        await client.refetchQueries({ queryKey: keys.project(id), exact: true })
      }
    }
    return !hasEdits(now.current.edits)
  }, [client, id, store, update])

  const flush = useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current)
    // Several may wait for the same save. Only one of them starts the next.
    while (running.current) await running.current
    if (!hasEdits(now.current.edits)) return now.current.held.size === 0
    setSaving(true)
    const work = save()
    running.current = work
    try {
      return (await work) && now.current.held.size === 0
    } finally {
      running.current = null
      setSaving(false)
    }
  }, [save])

  const schedule = useCallback(() => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void flush(), DELAY)
  }, [flush])

  const change = useCallback(
    (patch: Partial<Edits>) => {
      const latest = client.getQueryData<ProjectDetail>(keys.project(id))
      store(mergeEdits(now.current.edits, patch), now.current.base ?? (latest ? contentOf(latest) : null))
      schedule()
    },
    [client, id, schedule, store],
  )
  const changeList = useCallback(
    (slot: string, update: (items: ListItemValue[]) => ListItemValue[]) => {
      const latest = client.getQueryData<ProjectDetail>(keys.project(id))
      const items = now.current.edits.slots[slot] ?? (latest && contentOf(latest)?.slots[slot])
      change({ slots: { [slot]: update(isList(items) ? items : []) } })
    },
    [change, client, id],
  )
  useEffect(() => {
    if (!paused && hasEdits(now.current.edits)) schedule()
  }, [paused, schedule])
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => onReconnect(() => void (hasEdits(now.current.edits) && flush())), [flush])

  const server = contentOf(project)
  const content = useMemo(() => server && applyEdits(server, edits), [server, edits])
  const collided = useMemo(() => (server && base ? collisions(edits, base, server).length > 0 : false), [server, base, edits])
  const dirty = hasEdits(edits)
  return {
    content,
    issues: dirty ? issues : [],
    invalid: (dirty && issues.length > 0) || [...held.values()].includes(true),
    status: collided && !saving ? 'collision' : error && dirty ? 'failed' : saving ? 'saving' : dirty || held.size > 0 ? 'unsaved' : 'saved',
    error,
    change,
    changeList,
    hold,
    flush,
    keepMine: () => {
      store(now.current.edits, server)
      void flush()
    },
    useTheirs: () => {
      setIssues([])
      store(noEdits, null)
    },
  }
}
