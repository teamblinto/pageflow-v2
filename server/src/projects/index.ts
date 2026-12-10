import { ApiError, type Id, type PageCheck, type PageContent, type ProjectDetail, type ProjectRevision, type TemplateVersion } from '@pageflow/shared'
import { keepRunCounts } from '../ai/store'
import { assertOwner, type Actor } from '../http/context'
import { invalid } from '../http/errors'
import { alreadyGone, bestMatches, copyName, cutAtWord, trashItem, type TrashRow } from '../library/common'
import { workspaceSettings } from '../members/settings'
import type { Projects, Services, WriteContent } from '../services'
import { adaptTo } from '../templates/fit'
import { copyVersion, purgeUnusedTemplates } from '../templates/versions'
import { newId, nowIso } from '../util'
import { briefOf, checksOf, contentOf, findProject, linkAuthors, listSummaries, liveProject, storedBrief, summaryOf, type ProjectRow } from './rows'
import { assertUsable, nameFromPrompt, saveDraft } from './setup'
import { BROWSER, settled, writeRevision } from './writer'

interface RevisionRow {
  rev: number
  content: string
  template_version_id: Id
  summary: string
  kind: ProjectRevision['kind']
  user_id: Id
  run_id: Id | null
  created_at: string
  published: number
}

const INTERRUPTED = 'interrupted'
const interrupted = (message = 'The build was interrupted before it finished.'): PageCheck => ({ id: INTERRUPTED, severity: 'error', message, slot: null })
const wait = () => new ApiError('conflict', 'Wait for the build to finish.')
const notBuilt = () => new ApiError('invalid', 'This project hasn’t been built yet.')

export function createProjects(s: Services): Projects {
  const { db, bus, audit } = s

  function detail(id: Id): ProjectDetail {
    const row = liveProject(db, id)
    const { thumbnail: _thumbnail, ...summary } = summaryOf(db, id)
    return {
      ...summary,
      brief: briefOf(row),
      templateVersion: row.template_version_id === null ? null : s.templates.findVersion(row.template_version_id),
      content: contentOf(row),
      rev: row.rev,
      draftRev: row.draft_rev,
      checks: checksOf(row),
      buildThreadId: row.thread_id,
      createdAt: row.created_at,
    }
  }
  /** Responses and templates say which projects use them. Null is a project that isn't there. */
  function announceUse(before: ProjectRow | null, after: ProjectRow | null): void {
    if ((before?.submission_id ?? null) !== (after?.submission_id ?? null)) bus.change('submissions')
    if ((before?.template_version_id ?? null) !== (after?.template_version_id ?? null)) bus.change('templates')
  }
  /** Runs a change to a project that exists and announces it. */
  const change = (id: Id, fn: (row: ProjectRow) => void): ProjectDetail =>
    db.tx(() => {
      const before = liveProject(db, id)
      fn(before)
      announceUse(before, liveProject(db, id))
      bus.change('projects', id)
      return detail(id)
    })
  function versionOf(id: Id | null): TemplateVersion {
    const version = id === null ? null : s.templates.findVersion(id)
    if (!version) throw new ApiError('invalid', 'Choose a template first.')
    return version
  }
  const saveChecks = (row: ProjectRow, checks: PageCheck[], building: boolean) =>
    db.run('UPDATE projects SET checks = ?, status = ? WHERE id = ?', JSON.stringify(checks), building ? 'building' : settled(row.rev, checks), row.id)

  /** While a build runs, the page belongs to that run alone. */
  const ownsBuild = (projectId: Id, runId: Id | null) =>
    runId !== null &&
    db.one("SELECT 1 FROM runs r JOIN threads t ON t.id = r.thread_id WHERE r.id = ? AND t.project_id = ? AND r.status IN ('queued', 'running', 'waiting')", runId, projectId) !== undefined

  const writeContent = (actor: Actor, { projectId, rev, content, summary, kind, runId }: WriteContent): ProjectDetail =>
    change(projectId, (row) => {
      if (row.status === 'draft') throw notBuilt()
      if (row.building && !ownsBuild(projectId, runId)) throw wait()
      if (row.rev !== rev)
        throw new ApiError(
          'conflict',
          runId === null
            ? 'The page changed while you were editing. Your text is still here, so check it and save again.'
            : `The page is at revision ${row.rev}, but this change was made on revision ${rev}. Read the page again first.`,
        )
      writeRevision(s, actor.userId, row, { content, version: versionOf(row.template_version_id), summary, kind, runId })
    })

  /** Says what the history calls the version. One that was itself restored keeps its name. */
  function restoredName(projectId: Id, { rev, kind, summary }: RevisionRow): string {
    if (kind === 'restore') return summary
    const next = db.one<{ kind: string }>('SELECT kind FROM project_revisions WHERE project_id = ? AND rev = ?', projectId, rev + 1)
    const isBuild = kind === 'build' && next?.kind !== 'build'
    return `Restored “${isBuild ? 'First build' : summary.length > 60 ? `${cutAtWord(summary, 59)}…` : summary}”`
  }

  return {
    list: () => listSummaries(db),
    get: (_actor, id) => detail(id),
    create: (actor, { prompt }) =>
      db.tx(() => {
        const text = prompt.trim() || workspaceSettings(db).defaultPrompt
        const id = newId('prj')
        const at = nowIso()
        db.insert('projects', {
          id,
          name: nameFromPrompt(db, text),
          status: 'draft',
          step: 'brief',
          brief: JSON.stringify({ prompt: text, formId: null, submissionId: null, answers: [], linkAuthors: prompt.trim() ? linkAuthors(text, actor, null) : {} }),
          rev: 0,
          draft_rev: 1,
          checks: '[]',
          created_by: actor.userId,
          created_at: at,
          updated_by: actor.userId,
          updated_at: at,
        })
        bus.change('projects', id)
        return detail(id)
      }),
    updateDraft: (actor, { projectId, rev, patch }) => change(projectId, (row) => saveDraft(db, actor, row, rev, patch)),
    confirmBuild: (actor, id) =>
      db.tx(() => {
        const row = liveProject(db, id)
        // Pressed twice, or by two people: the first one started it.
        if (row.status !== 'draft') return detail(id)
        if (row.template_version_id === null) throw new ApiError('invalid', 'Choose a template first.')
        assertUsable(db, id, row.template_version_id)
        const { prompt } = briefOf(row)
        if (!prompt.trim()) throw invalid({ prompt: 'Describe what you want to build.' })
        // From here on the brief and the template version are fixed: `updateDraft` only accepts drafts.
        db.run("UPDATE projects SET status = 'building', updated_by = ?, updated_at = ? WHERE id = ?", actor.userId, nowIso(), id)
        s.threads.openBuild(actor, { projectId: id, title: row.name, prompt })
        bus.change('projects', id)
        return detail(id)
      }),
    rename: (_actor, id, name) =>
      change(id, () => {
        if (!name.trim()) throw invalid({ name: 'Enter a name.' })
        db.run('UPDATE projects SET name = ? WHERE id = ?', name.trim(), id)
      }),
    duplicate: (actor, sourceId) =>
      db.tx(() => {
        const source = liveProject(db, sourceId)
        const id = newId('prj')
        const at = nowIso()
        const isDraft = source.status === 'draft'
        db.insert('projects', {
          id,
          name: copyName(source.name),
          status: isDraft ? 'draft' : 'needs_attention',
          step: source.step,
          brief: JSON.stringify(storedBrief(source)),
          submission_id: source.submission_id,
          rev: 0,
          draft_rev: 1,
          checks: '[]',
          created_by: actor.userId,
          created_at: at,
          updated_by: actor.userId,
          updated_at: at,
        })
        const version = source.template_version_id === null ? null : versionOf(source.template_version_id)
        const versionId = version?.projectId ? copyVersion(db, version.id, id, actor.userId) : (version?.id ?? null)
        db.run('UPDATE projects SET template_version_id = ? WHERE id = ?', versionId, id)
        if (source.thread_id !== null) s.threads.openBuild(actor, { projectId: id, title: copyName(source.name), prompt: null })
        // An unfinished page stays unfinished in the copy.
        const extra = source.building ? [interrupted('This page was copied before its build finished.')] : checksOf(source).filter((c) => c.id === INTERRUPTED)
        const content = contentOf(source)
        if (content) writeRevision(s, actor.userId, liveProject(db, id), { content, version: versionOf(versionId), summary: `Copied from ${source.name}`, kind: 'copy', runId: null, extra })
        else if (!isDraft) saveChecks(liveProject(db, id), extra, false)
        announceUse(null, liveProject(db, id))
        bus.change('projects', id)
        return detail(id)
      }),
    remove: (actor, id) =>
      db.tx(() => {
        const row = liveProject(db, id)
        // Not only hidden: a restored project comes back unpublished.
        if (db.one('SELECT 1 FROM page_links WHERE project_id = ? AND live_publication_id IS NOT NULL', id) && s.publishing.unpublish(actor, id) instanceof Promise)
          throw new Error('Unpublishing has to finish inside this transaction.')
        db.run('UPDATE projects SET deleted_at = ?, deleted_by = ? WHERE id = ?', nowIso(), actor.userId, id)
        s.threads.stopRuns({ projectId: id })
        audit.record(actor.userId, 'project.deleted', { kind: 'project', id })
        announceUse(row, null)
        bus.change('projects', id)
        bus.change('publishing', id)
        bus.change('trash')
      }),
    updateContent: (actor, input) => writeContent(actor, { ...input, kind: 'edit', runId: null }),
    writeContent,
    revisions(_actor, id) {
      liveProject(db, id)
      return db
        .all<RevisionRow>(
          `SELECT r.*, EXISTS (SELECT 1 FROM publications pub WHERE pub.project_id = r.project_id AND pub.rev = r.rev) AS published
           FROM project_revisions r WHERE r.project_id = ? ORDER BY r.rev DESC`,
          id,
        )
        .map((r) => ({
          rev: r.rev,
          projectId: id,
          content: JSON.parse(r.content) as PageContent,
          templateVersionId: r.template_version_id,
          summary: r.summary,
          kind: r.kind,
          author: r.run_id === null ? { type: 'user', userId: r.user_id } : { type: 'ai', runId: r.run_id, userId: r.user_id },
          createdAt: r.created_at,
          published: r.published === 1,
        }))
    },
    restoreRevision: (actor, id, rev) =>
      change(id, (row) => {
        const revision = db.one<RevisionRow>('SELECT * FROM project_revisions WHERE project_id = ? AND rev = ?', id, rev)
        if (!revision) throw new ApiError('not_found', 'This version doesn’t exist.')
        if (row.building) throw wait()
        writeRevision(s, actor.userId, row, {
          content: JSON.parse(revision.content) as PageContent,
          version: versionOf(revision.template_version_id),
          summary: restoredName(id, revision),
          kind: 'restore',
          runId: null,
        })
      }),
    revision(id, rev) {
      liveProject(db, id)
      const row = db.one<RevisionRow>('SELECT * FROM project_revisions WHERE project_id = ? AND rev = ?', id, rev)
      const version = row && s.templates.findVersion(row.template_version_id)
      if (!version) throw new ApiError('not_found', 'This version doesn’t exist.')
      return { content: JSON.parse(row.content) as PageContent, version }
    },
    changeTemplate: (actor, { projectId, versionId, summary, runId }) =>
      change(projectId, (row) => {
        if (row.building) throw wait()
        if (versionId === row.template_version_id) return
        assertUsable(db, projectId, versionId)
        const content = contentOf(row)
        const version = versionOf(versionId)
        if (content) writeRevision(s, actor.userId, row, { content: adaptTo(s.media, version, content), version, summary, kind: 'template', runId })
        // A setup screen that is open elsewhere must not put the old choice back.
        else db.run('UPDATE projects SET template_version_id = ?, draft_rev = draft_rev + 1, updated_by = ?, updated_at = ? WHERE id = ?', versionId, actor.userId, nowIso(), projectId)
      }),
    recordBrowserChecks: (id, rev, checks) =>
      db.tx(() => {
        const row = findProject(db, id)
        if (!row || row.rev !== rev) return
        const found = checks.map((c) => (c.id.startsWith(BROWSER) ? c : { ...c, id: `${BROWSER}${c.id}` }))
        saveChecks(row, [...checksOf(row).filter((c) => !c.id.startsWith(BROWSER)), ...found], row.building === 1)
        db.run('UPDATE projects SET checked_rev = ? WHERE id = ?', rev, id)
        bus.change('projects', id)
      }),
    settle: (id, outcome) =>
      db.tx(() => {
        // Deleting a project stops its runs, so this also comes for projects in the trash.
        const row = findProject(db, id)
        if (!row || row.status === 'draft') return
        const last = db.one<{ kind: string }>('SELECT r.kind FROM runs r JOIN threads t ON t.id = r.thread_id WHERE t.project_id = ? ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1', id)
        const wasBuild = row.status === 'building' || last?.kind === 'build'
        const checks = checksOf(row)
        const others = checks.filter((c) => c.id !== INTERRUPTED)
        // A stopped or failed build that wrote nothing is as unfinished as it was before.
        saveChecks(row, !wasBuild ? checks : outcome === 'interrupted' ? [...others, interrupted()] : outcome === 'finished' ? others : checks, false)
        bus.change('projects', id)
      }),

    trashed: () => db.all<TrashRow>('SELECT id, name AS label, deleted_at, deleted_by FROM projects WHERE deleted_at IS NOT NULL').map((row) => trashItem('project', row)),
    restore: (actor, id) =>
      db.tx(() => {
        if (db.run('UPDATE projects SET deleted_at = NULL, deleted_by = NULL WHERE id = ? AND deleted_at IS NOT NULL', id) === 0) throw alreadyGone()
        const row = liveProject(db, id)
        // Its runs were stopped when it was deleted.
        if (row.status === 'building') saveChecks(row, checksOf(row), false)
        audit.record(actor.userId, 'project.restored', { kind: 'project', id })
        announceUse(null, row)
        bus.change('projects', id)
        bus.change('trash')
      }),
    purge: (actor, id) =>
      db.tx(() => {
        if (actor) assertOwner(actor)
        const row = findProject(db, id)
        // The project and its own template versions point at each other, so one link goes first. The rest cascades.
        if (db.run('UPDATE projects SET template_version_id = NULL WHERE id = ? AND deleted_at IS NOT NULL', id) === 0) throw alreadyGone()
        keepRunCounts(db, id)
        db.run('DELETE FROM project_revisions WHERE project_id = ?', id)
        db.run('DELETE FROM template_versions WHERE project_id = ?', id)
        db.run('DELETE FROM projects WHERE id = ?', id)
        purgeUnusedTemplates(db)
        audit.record(actor?.userId ?? null, 'project.purged', { kind: 'project', id })
        announceUse(row ?? null, null)
        bus.change('projects', id)
        bus.change('trash')
      }),
    search: (text, limit) =>
      bestMatches(
        db.all<{ id: Id; name: string; template: string | null }>(
          `SELECT p.id, p.name, t.name AS template FROM projects p
           LEFT JOIN template_versions v ON v.id = p.template_version_id LEFT JOIN templates t ON t.id = v.template_id
           WHERE p.deleted_at IS NULL ORDER BY p.updated_at DESC, p.rowid DESC`,
        ),
        text,
        limit,
      ).map((p) => ({ kind: 'project', id: p.id, label: p.name, hint: p.template ?? 'Draft' })),
  }
}
