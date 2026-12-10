import {
  ApiError,
  checkPage,
  conformsToTemplate,
  fillTemplate,
  validateContent,
  type FormDetail,
  type FormSummary,
  type Id,
  type PageContent,
  type PageLink,
  type ProjectDetail,
  type ProjectRevision,
  type ProjectSummary,
  type PublishInput,
  type Submission,
  type SubmissionSummary,
  type TemplateDetail,
  type TemplateSummary,
  type TemplateVersion,
  type TemplateVersionSummary,
  type ThreadDetail,
  type ThreadSummary,
} from '@pageflow/shared'
import type { Db, Deletable, FormRow, PageLinkRow, ProjectRow, SubmissionRow, TemplateRow, ThreadRow, UserRow } from './db'

/** Rules and row → view mapping. HTTP-style methods and AI tools both call these. */

export const uid = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`
export const nowIso = () => new Date().toISOString()
const DAY = 86_400_000
const alive = <T extends Deletable>(rows: T[]) => rows.filter((r) => !r.deletedAt)
const newestFirst = <T extends { updatedAt: string }>(rows: T[]) => [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

function one<T extends { id: Id } & Deletable>(rows: T[], id: Id, what: string): T {
  const row = rows.find((r) => r.id === id && !r.deletedAt)
  if (!row) throw new ApiError('not_found', `This ${what} doesn’t exist or was deleted.`)
  return row
}

// ── Forms ─────────────────────────────────────────────────────────────────

export const getForm = (db: Db, id: Id) => one(db.forms, id, 'form')

export function formSummary(db: Db, row: FormRow): FormSummary {
  const responses = db.submissions.filter((s) => s.formId === row.id)
  return {
    id: row.id,
    publicId: row.publicId,
    title: row.draft.title,
    status: row.status,
    questionCount: row.draft.fields.filter((f) => f.type !== 'section').length,
    responseCount: responses.length,
    lastResponseAt: responses.map((r) => r.createdAt).sort().at(-1) ?? null,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
  }
}
export function formDetail(db: Db, row: FormRow): FormDetail {
  const live = db.formVersions.find((v) => v.id === row.liveVersionId) ?? null
  return {
    ...formSummary(db, row),
    draft: row.draft,
    live,
    hasUnpublishedChanges: live !== null && JSON.stringify(live.schema) !== JSON.stringify(row.draft),
    rev: row.rev,
  }
}
export const listForms = (db: Db) => newestFirst(alive(db.forms)).map((f) => formSummary(db, f))

export function submissionView(db: Db, { requestKey: _requestKey, ...row }: SubmissionRow): Submission {
  const schema = db.formVersions.find((v) => v.id === row.formVersionId)?.schema
  if (!schema) throw new ApiError('not_found', 'This response doesn’t exist.')
  const firstAnswer = schema.fields.map((f) => row.answers[f.id]).find((v): v is string => typeof v === 'string' && v.trim() !== '')
  return {
    ...row,
    schema,
    label: firstAnswer ?? 'Untitled response',
    usedByProjectIds: alive(db.projects).filter((p) => p.brief.submissionId === row.id).map((p) => p.id),
  }
}
export const listSubmissions = (db: Db, formId: Id): SubmissionSummary[] =>
  db.submissions
    .filter((s) => s.formId === formId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((s) => {
      const { schema: _schema, answers: _answers, ...summary } = submissionView(db, s)
      return summary
    })

// ── Templates ─────────────────────────────────────────────────────────────

export const getTemplate = (db: Db, id: Id) => one(db.templates, id, 'template')
const versionsOf = (db: Db, templateId: Id) =>
  db.templateVersions.filter((v) => v.templateId === templateId && !v.projectId).sort((a, b) => b.number - a.number)

const versionSummary = ({ files: _files, manifest: _manifest, sample: _sample, ...summary }: TemplateVersion): TemplateVersionSummary => summary

export function templateSummary(db: Db, row: TemplateRow): TemplateSummary {
  const latest = versionsOf(db, row.id)[0]
  const versionIds = new Set(db.templateVersions.filter((v) => v.templateId === row.id).map((v) => v.id))
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
    latest: latest ? versionSummary(latest) : null,
    projectCount: alive(db.projects).filter((p) => p.templateVersionId && versionIds.has(p.templateVersionId)).length,
    hasDraft: row.draft !== null,
  }
}
export function templateDetail(db: Db, row: TemplateRow): TemplateDetail {
  const versions = versionsOf(db, row.id)
  return { ...templateSummary(db, row), latest: versions[0] ?? null, versions: versions.map(versionSummary), draft: row.draft, draftRev: row.draftRev }
}
export const listTemplates = (db: Db) => newestFirst(alive(db.templates)).map((t) => templateSummary(db, t))

// ── Projects ──────────────────────────────────────────────────────────────

export const getProject = (db: Db, id: Id) => one(db.projects, id, 'project')
export const versionFor = (db: Db, project: ProjectRow) => db.templateVersions.find((v) => v.id === project.templateVersionId) ?? null

const livePublication = (db: Db, projectId: Id) => db.publications.find((p) => p.projectId === projectId && p.live) ?? null

function publicationState(db: Db, project: ProjectRow): ProjectSummary['publication'] {
  const link = db.pageLinks.find((l) => l.projectId === project.id)
  const live = livePublication(db, project.id)
  return link && live ? { state: link.visibility, slug: link.slug, hasChanges: live.rev !== project.rev } : null
}
export function projectSummary(db: Db, row: ProjectRow): ProjectSummary {
  const version = versionFor(db, row)
  const submission = db.submissions.find((s) => s.id === row.brief.submissionId)
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    step: row.step,
    clientName: submission ? submissionView(db, submission).label : null,
    templateName: version ? (db.templates.find((t) => t.id === version.templateId)?.name ?? null) : null,
    updatedAt: row.updatedAt,
    updatedBy: row.updatedBy,
    publication: publicationState(db, row),
    thumbnail: version && row.content ? { rev: row.rev } : null,
  }
}
export function projectDetail(db: Db, row: ProjectRow): ProjectDetail {
  const { thumbnail: _thumbnail, ...summary } = projectSummary(db, row)
  return {
    ...summary,
    brief: row.brief,
    templateVersion: versionFor(db, row),
    content: row.content,
    rev: row.rev,
    draftRev: row.draftRev,
    checks: row.checks,
    buildThreadId: row.buildThreadId,
    createdAt: row.createdAt,
  }
}
export const listProjects = (db: Db) => newestFirst(alive(db.projects)).map((p) => projectSummary(db, p))

export function settleStatus(row: ProjectRow): void {
  if (row.status === 'draft') return
  // A build that never wrote anything can't be ready.
  row.status = row.rev === 0 || row.checks.some((c) => c.severity === 'error') ? 'needs_attention' : 'ready'
}

/** The only writer of project content: validates, renders, verifies, then records a revision. */
export function writeContent(
  db: Db,
  row: ProjectRow,
  input: { content: PageContent; summary: string; kind: ProjectRevision['kind']; author: ProjectRevision['author']; building?: boolean },
): void {
  const version = versionFor(db, row)
  if (!version) throw new ApiError('invalid', 'Choose a template first.')
  const issues = validateContent(version.manifest, input.content)
  if (issues.length > 0)
    throw new ApiError('invalid', issues[0]?.message ?? 'Some content doesn’t fit the template.', Object.fromEntries(issues.map((i) => [i.path, i.message])))
  if (!conformsToTemplate(fillTemplate(version.files, input.content), version.files, input.content))
    throw new ApiError('invalid', 'The page no longer matches its template.')
  row.content = input.content
  row.rev += 1
  row.updatedAt = nowIso()
  row.updatedBy = input.author.userId
  row.checks = checkPage(version.manifest, version.sample, input.content)
  if (!input.building) settleStatus(row)
  db.revisions.push({
    rev: row.rev,
    projectId: row.id,
    content: input.content,
    templateVersionId: version.id,
    summary: input.summary,
    kind: input.kind,
    author: input.author,
    createdAt: row.updatedAt,
    published: false,
  })
}

// ── Publishing ────────────────────────────────────────────────────────────

export const PAGE_HOSTS = { public: 'preview.example.com', private: 'pf.example.com' } as const
const RESERVED = new Set(['admin', 'api', 'app', 'assets', 'f', 'healthz', 'invite', 'login', 'media', 'p', 'private', 'settings', 'sign-in', 'static'])

export const slugify = (text: string) =>
  text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)

export function slugProblem(db: Db, projectId: Id, slug: string): string | null {
  if (!slug) return 'Enter a link.'
  if (slug.length > 60) return 'Use 60 characters or fewer.'
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return 'Use lowercase letters, numbers and single hyphens.'
  if (RESERVED.has(slug)) return 'This link is reserved.'
  if (db.pageLinks.some((l) => l.projectId !== projectId && (l.slug === slug || l.oldSlugs.includes(slug)))) return 'Another page uses this link.'
  return null
}
export function suggestSlug(db: Db, project: ProjectRow): string {
  const base = slugify(project.name) || 'landing-page'
  let slug = base
  for (let n = 2; slugProblem(db, project.id, slug); n++) slug = `${base}-${n}`
  return slug
}
function requireLink(db: Db, projectId: Id): PageLinkRow {
  const link = db.pageLinks.find((l) => l.projectId === projectId)
  if (!link) throw new ApiError('not_found', 'This page isn’t published.')
  return link
}
export function linkView(db: Db, projectId: Id): PageLink | null {
  const link = db.pageLinks.find((l) => l.projectId === projectId)
  if (!link) return null
  const publications = db.publications.filter((p) => p.projectId === projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const live = publications.find((p) => p.live)
  return {
    projectId,
    slug: link.slug,
    visibility: link.visibility,
    noindex: link.noindex,
    live: live ?? null,
    publications,
    shareLinks: link.shareLinks.map(({ token: _token, ...rest }) => rest).reverse(),
    displayUrl: `${PAGE_HOSTS[link.visibility]}/${link.slug}`,
    url: `https://${PAGE_HOSTS[link.visibility]}/${link.slug}`,
    hasChanges: live ? live.rev !== getProject(db, projectId).rev : false,
  }
}
export function applyLink(db: Db, projectId: Id, patch: Partial<PublishInput>): void {
  const link = requireLink(db, projectId)
  if (patch.slug !== undefined && patch.slug !== link.slug) {
    const problem = slugProblem(db, projectId, patch.slug)
    if (problem) throw new ApiError('invalid', problem, { slug: problem })
    link.oldSlugs = [...link.oldSlugs.filter((s) => s !== patch.slug), link.slug]
    link.slug = patch.slug
  }
  if (patch.visibility) link.visibility = patch.visibility
  if (patch.noindex !== undefined) link.noindex = patch.noindex
}
export function publish(db: Db, projectId: Id, input: PublishInput, userId: Id): void {
  const project = getProject(db, projectId)
  const version = versionFor(db, project)
  if (project.status !== 'ready' || !version || !project.content)
    throw new ApiError('invalid', project.status === 'building' ? 'Wait for the build to finish.' : 'Fix the page checks before publishing.')
  const problem = slugProblem(db, projectId, input.slug)
  if (problem) throw new ApiError('invalid', problem, { slug: problem })
  if (db.pageLinks.some((l) => l.projectId === projectId)) applyLink(db, projectId, input)
  else db.pageLinks.push({ projectId, ...input, oldSlugs: [], shareLinks: [] })
  for (const p of db.publications) if (p.projectId === projectId) p.live = false
  db.publications.push({
    id: uid('pub'),
    projectId,
    rev: project.rev,
    createdAt: nowIso(),
    createdBy: userId,
    live: true,
  })
  const revision = db.revisions.find((r) => r.projectId === projectId && r.rev === project.rev)
  if (revision) revision.published = true
}
export function unpublish(db: Db, projectId: Id): void {
  requireLink(db, projectId)
  for (const p of db.publications) if (p.projectId === projectId) p.live = false
}
export function addShareLink(db: Db, projectId: Id, input: { label: string; days: number }, userId: Id) {
  const link = requireLink(db, projectId)
  const row = {
    id: uid('sh'),
    label: input.label.trim() || 'Share link',
    createdAt: nowIso(),
    createdBy: userId,
    expiresAt: new Date(Date.now() + input.days * DAY).toISOString(),
    revokedAt: null,
    token: crypto.randomUUID().replaceAll('-', ''),
  }
  link.shareLinks.push(row)
  const { token, ...view } = row
  return { ...view, url: `https://${PAGE_HOSTS.private}/${link.slug}?share=${token}` }
}

// ── Deleting ──────────────────────────────────────────────────────────────

export const TRASH_DAYS = 30
export function moveToTrash(db: Db, kind: 'project' | 'form' | 'template', id: Id, userId: Id): void {
  const row = kind === 'project' ? getProject(db, id) : kind === 'form' ? getForm(db, id) : getTemplate(db, id)
  row.deletedAt = nowIso()
  row.deletedBy = userId
  if (kind === 'project' && db.pageLinks.some((l) => l.projectId === id)) unpublish(db, id)
}

// ── Threads ───────────────────────────────────────────────────────────────

export const ACTIVE = new Set(['queued', 'running', 'waiting'])
export function threadSummary(db: Db, row: ThreadRow): ThreadSummary {
  const run = db.runs.findLast((r) => r.threadId === row.id && ACTIVE.has(r.status)) ?? null
  return { id: row.id, kind: row.kind, title: row.title, updatedAt: row.updatedAt, activeRun: run }
}
export function threadDetail(db: Db, row: ThreadRow): ThreadDetail {
  const runs = db.runs.filter((r) => r.threadId === row.id)
  const reported = runs.flatMap((r) => r.usage ?? [])
  const sum = (key: 'inputTokens' | 'cachedTokens' | 'outputTokens') => reported.reduce((total, u) => total + (u[key] ?? 0), 0)
  return {
    ...threadSummary(db, row),
    projectId: row.projectId,
    messages: db.messages.filter((m) => m.threadId === row.id),
    lastRun: runs.at(-1) ?? null,
    usage: { inputTokens: sum('inputTokens'), cachedTokens: sum('cachedTokens'), outputTokens: sum('outputTokens'), reported: reported.length, unreported: runs.filter((r) => !r.usage && !ACTIVE.has(r.status)).length },
  }
}
export function getThread(db: Db, id: Id, user: UserRow): ThreadRow {
  const row = db.threads.find((t) => t.id === id)
  // Chats are private to their author. Build threads are shared.
  if (!row || (row.kind === 'chat' && row.ownerId !== user.id)) throw new ApiError('not_found', 'This chat doesn’t exist.')
  return row
}
