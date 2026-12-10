import type { Id, PageCheck, PageContent, ProjectBrief, ProjectStatus, ProjectSummary, SetupStep, Visibility } from '@pageflow/shared'
import { typedAddresses } from '../ai/profiles/chat/web'
import type { Db } from '../db'
import type { Actor } from '../http/context'
import { notFound } from '../http/errors'

export interface ProjectRow {
  id: Id
  name: string
  /** As stored. Use `building` to decide who may write. */
  status: ProjectStatus
  step: SetupStep
  brief: string
  submission_id: Id | null
  template_version_id: Id | null
  content: string | null
  rev: number
  draft_rev: number
  checks: string
  /** The last revision Chromium has looked at. */
  checked_rev: number
  updated_by: Id
  updated_at: string
  created_at: string
  thread_id: Id | null
  building: number
}

/**
 * A build that is continued is a new run on a project that was settled before. The run
 * counts from the moment it is queued, not only from its first write. For a query on `projects p`.
 */
export const BUILDING = `(p.status = 'building' OR EXISTS (
  SELECT 1 FROM threads bt JOIN runs br ON br.thread_id = bt.id
  WHERE bt.project_id = p.id AND br.kind = 'build' AND br.status IN ('queued', 'running', 'waiting')))`

const ROW = `SELECT p.*, t.id AS thread_id, ${BUILDING} AS building FROM projects p LEFT JOIN threads t ON t.project_id = p.id WHERE p.id = ?`

/** Also finds deleted projects. */
export const findProject = (db: Db, id: Id) => db.one<ProjectRow>(ROW, id)
export function liveProject(db: Db, id: Id): ProjectRow {
  const row = db.one<ProjectRow>(`${ROW} AND p.deleted_at IS NULL`, id)
  if (!row) throw notFound('project')
  return row
}

export const statusOf = (row: Pick<ProjectRow, 'status' | 'building'>): ProjectStatus => (row.building ? 'building' : row.status)
export const contentOf = (row: ProjectRow) => row.content === null ? null : (JSON.parse(row.content) as PageContent)
export const checksOf = (row: ProjectRow) => JSON.parse(row.checks) as PageCheck[]
interface StoredBrief extends ProjectBrief {
  /** Who typed each address in the prompt. Null when the AI wrote it or nobody knows. */
  linkAuthors?: Record<string, Id | null>
}
/** A purged submission disappears from the column by itself, so the column is right about it. */
export const storedBrief = (row: ProjectRow): StoredBrief => ({ ...(JSON.parse(row.brief) as StoredBrief), submissionId: row.submission_id })
export function briefOf(row: ProjectRow): ProjectBrief {
  const { linkAuthors: _, ...brief } = storedBrief(row)
  return brief
}
const addressesIn = (text: string) => typedAddresses([{ role: 'user', refs: [], parts: [{ type: 'text', text }] }])
/** An address that was there before keeps its author, whoever saves the rest. In a run the AI writes, not its member. */
export function linkAuthors(prompt: string, actor: Actor, before: StoredBrief | null): Record<string, Id | null> {
  const old = addressesIn(before?.prompt ?? '')
  return Object.fromEntries([...addressesIn(prompt)].map((a) => [a, old.has(a) ? (before?.linkAuthors?.[a] ?? null) : actor.signal ? null : actor.userId]))
}
/** The project's request, and the addresses in it that this member typed. */
export function linksTypedBy(db: Db, projectId: Id, userId: Id): { prompt: string; links: string[] } {
  const { prompt, linkAuthors: authors = {} } = storedBrief(liveProject(db, projectId))
  return { prompt, links: Object.keys(authors).filter((a) => authors[a] === userId) }
}

interface SummaryRow extends Pick<ProjectRow, 'id' | 'name' | 'status' | 'step' | 'updated_at' | 'updated_by' | 'rev' | 'building'> {
  has_content: number
  client_name: string | null
  template_name: string | null
  slug: string | null
  visibility: Visibility | null
  live_rev: number | null
}
const SUMMARY = `
SELECT p.id, p.name, p.status, p.step, p.updated_at, p.updated_by, p.rev, p.content IS NOT NULL AS has_content, ${BUILDING} AS building,
  s.label AS client_name, t.name AS template_name, l.slug, l.visibility, pub.rev AS live_rev
FROM projects p
LEFT JOIN submissions s ON s.id = p.submission_id
LEFT JOIN template_versions v ON v.id = p.template_version_id
LEFT JOIN templates t ON t.id = v.template_id
LEFT JOIN page_links l ON l.project_id = p.id
LEFT JOIN publications pub ON pub.id = l.live_publication_id
WHERE p.deleted_at IS NULL`

const toSummary = (row: SummaryRow): ProjectSummary => ({
  id: row.id,
  name: row.name,
  status: statusOf(row),
  step: row.step,
  clientName: row.client_name,
  templateName: row.template_name,
  updatedAt: row.updated_at,
  updatedBy: row.updated_by,
  publication: row.slug !== null && row.visibility !== null && row.live_rev !== null ? { state: row.visibility, slug: row.slug, hasChanges: row.live_rev !== row.rev } : null,
  thumbnail: row.has_content ? { rev: row.rev } : null,
})
export const listSummaries = (db: Db): ProjectSummary[] => db.all<SummaryRow>(`${SUMMARY} ORDER BY p.updated_at DESC, p.rowid DESC`).map(toSummary)
export function summaryOf(db: Db, id: Id): ProjectSummary {
  const row = db.one<SummaryRow>(`${SUMMARY} AND p.id = ?`, id)
  if (!row) throw notFound('project')
  return toSummary(row)
}
