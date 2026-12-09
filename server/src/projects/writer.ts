import { checkPage, type Id, type PageCheck, type PageContent, type ProjectRevision, type ProjectStatus, type TemplateVersion } from '@pageflow/shared'
import type { Services } from '../services'
import { assertFits } from '../templates/fit'
import { nowIso } from '../util'
import type { ProjectRow } from './rows'

export const BROWSER = 'browser:'

/** Only the checks decide. A build that never wrote anything can't be ready. */
export const settled = (rev: number, checks: PageCheck[]): ProjectStatus => (rev === 0 || checks.some((c) => c.severity === 'error') ? 'needs_attention' : 'ready')

export interface Revision {
  content: PageContent
  version: TemplateVersion
  summary: string
  kind: ProjectRevision['kind']
  runId: Id | null
  /** Checks that aren't about the content itself. */
  extra?: PageCheck[]
}

/**
 * The only code that writes page content. Every way to change a page ends here, inside a
 * transaction that has already checked who may write and on which revision.
 */
export function writeRevision(s: Services, userId: Id, row: ProjectRow, { content, version, summary, kind, runId, extra = [] }: Revision): void {
  const { skeleton_hash: hash } = s.db.one<{ skeleton_hash: string }>('SELECT skeleton_hash FROM template_versions WHERE id = ?', version.id)!
  assertFits(s.media, version, hash, content)
  const rev = row.rev + 1
  const at = nowIso()
  const json = JSON.stringify(content)
  // What Chromium found belongs to the revision it looked at, so it isn't carried over.
  const checks = [...checkPage(version.manifest, version.sample, content), ...extra]
  s.db.run(
    'UPDATE projects SET content = ?, template_version_id = ?, rev = ?, checks = ?, status = ?, updated_by = ?, updated_at = ? WHERE id = ?',
    json, version.id, rev, JSON.stringify(checks), row.building ? 'building' : settled(rev, checks), userId, at, row.id,
  )
  s.db.insert('project_revisions', {
    project_id: row.id,
    rev,
    content: json,
    template_version_id: version.id,
    summary: summary.trim().slice(0, 500) || 'Edited the page',
    kind,
    user_id: userId,
    run_id: runId,
    created_at: at,
  })
  s.bus.change('projects', row.id)
  s.db.afterCommit(() => s.previews.checkSoon(row.id))
}
