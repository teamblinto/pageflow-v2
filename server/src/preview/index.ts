import { ApiError, type Id } from '@pageflow/shared'
import { BUILDING } from '../projects/rows'
import type { Preview, Services } from '../services'
import { errorText, MINUTE } from '../util'
import { checkInBrowser, renderInput } from './checks'
import { previewPages } from './pages'

/** Writes often come in quick succession. Only the last one is worth a look. */
const QUIET_MS = 400
/** A page that changes this often during one check is still being worked on. */
const MAX_ROUNDS = 6

export function createPreview(s: Services): Preview {
  const pages = previewPages(s)
  const checking = new Map<Id, Promise<void>>()
  const soon = new Map<Id, NodeJS.Timeout>()

  /** The current revision, when Chromium hasn't seen it yet. */
  const unseen = (projectId: Id): number | null => {
    const row = s.db.one<{ rev: number; checked_rev: number }>('SELECT rev, checked_rev FROM projects WHERE id = ? AND deleted_at IS NULL AND content IS NOT NULL', projectId)
    return row && row.checked_rev < row.rev ? row.rev : null
  }
  const catchUp = async (projectId: Id): Promise<void> => {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const rev = unseen(projectId)
      if (rev === null) return
      const { content, version } = s.projects.revision(projectId, rev)
      const checks = await checkInBrowser(s, { files: version.files, manifest: version.manifest, content })
      // Ignored when the page has changed meanwhile. The next round looks at that.
      s.projects.recordBrowserChecks(projectId, rev, checks)
    }
    if (unseen(projectId) !== null) throw new ApiError('conflict', 'The page keeps changing. Try again when it’s finished.')
  }
  /** One check at a time per project. Callers that come later share it, because it goes on until the newest revision. */
  const ensureChecked = async (projectId: Id): Promise<void> => {
    const current = checking.get(projectId)
    if (current) {
      await current
      return unseen(projectId) === null ? undefined : ensureChecked(projectId)
    }
    const job = catchUp(projectId).finally(() => checking.delete(projectId))
    checking.set(projectId, job)
    await job
  }
  /** False when Chromium can't be reached, so that others needn't try. */
  const checkQuietly = async (projectId: Id): Promise<boolean> => {
    try {
      await ensureChecked(projectId)
    } catch (e) {
      const code = e instanceof ApiError ? e.code : null
      if (code === 'network') return false
      // Deleted or still being written: both normal.
      if (code !== 'not_found' && code !== 'conflict') s.log.error('a page check failed', { projectId, reason: errorText(e) })
    }
    return true
  }

  let resuming = false
  /** Checks that a restart or a missing renderer left open, one by one. Pages being built are checked by their run. */
  const resume = async (): Promise<void> => {
    if (resuming) return
    resuming = true
    try {
      const rows = s.db.all<{ id: Id }>(`SELECT p.id FROM projects p WHERE p.deleted_at IS NULL AND p.content IS NOT NULL AND p.checked_rev < p.rev AND NOT ${BUILDING} ORDER BY p.updated_at DESC LIMIT 100`)
      for (const { id } of rows) if (s.lifecycle.stopping || !(await checkQuietly(id))) break
    } finally {
      resuming = false
    }
  }
  s.lifecycle.every('page checks', 10 * MINUTE, resume)
  s.lifecycle.every('expired previews', MINUTE, () => pages.removeExpired())
  s.lifecycle.onStop('page checks', () => {
    for (const timer of soon.values()) clearTimeout(timer)
    soon.clear()
  })

  return {
    create: (actor, source) => pages.create(actor.userId, source),
    ensureChecked,
    checkSoon(projectId) {
      if (s.lifecycle.stopping) return
      clearTimeout(soon.get(projectId))
      const run = () => {
        soon.delete(projectId)
        void checkQuietly(projectId)
      }
      soon.set(projectId, setTimeout(run, QUIET_MS).unref())
    },
    async screenshot(page, width) {
      const input = await renderInput(s, page.files, page.content)
      const { screenshot } = await s.renderer.render({ ...input, width: Math.round(Math.min(1920, Math.max(320, width))), screenshot: true })
      if (!screenshot) throw new ApiError('network', 'The page checker didn’t send a picture. Try again.')
      return screenshot
    },
  }
}
