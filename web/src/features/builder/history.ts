import type { ProjectRevision } from '@pageflow/shared'

/** One line in the history: everything one request, or one sitting of manual edits, changed. */
export interface HistoryGroup {
  title: string
  latest: ProjectRevision
  /** Newest first, including `latest`. */
  steps: ProjectRevision[]
}
const SITTING = 10 * 60_000

function belongs(group: ProjectRevision[], next: ProjectRevision): boolean {
  const newer = group.at(-1)
  if (!newer) return false
  // A build that was stopped and continued is still one build.
  if (newer.kind === 'build' && next.kind === 'build') return true
  if (newer.author.type === 'ai') return next.author.type === 'ai' && next.author.runId === newer.author.runId
  return (
    next.author.type === 'user' &&
    next.author.userId === newer.author.userId &&
    newer.kind === 'edit' &&
    next.kind === 'edit' &&
    Date.parse(newer.createdAt) - Date.parse(next.createdAt) < SITTING
  )
}

/** @param revisions newest first */
export function groupRevisions(revisions: ProjectRevision[]): HistoryGroup[] {
  const groups: ProjectRevision[][] = []
  for (const revision of revisions) {
    const last = groups.at(-1)
    if (last && belongs(last, revision)) last.push(revision)
    else groups.push([revision])
  }
  return groups.flatMap((steps) => {
    const [latest] = steps
    if (!latest) return []
    const summaries = [...new Set(steps.map((s) => s.summary))]
    const title = latest.kind === 'build' ? 'First build' : latest.kind === 'edit' && summaries.length > 1 ? 'Edited content' : latest.summary
    return [{ title, latest, steps }]
  })
}

/** The version to restore to undo the request that produced `rev`, or null for the first build. */
export function beforeRequest(revisions: ProjectRevision[], rev: number): number | null {
  const group = groupRevisions(revisions).find((g) => g.steps.some((s) => s.rev === rev))
  const first = group?.steps.at(-1)
  if (!first) return null
  return revisions.find((r) => r.rev < first.rev)?.rev ?? null
}
