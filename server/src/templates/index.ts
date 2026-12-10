import { ApiError, blankTemplate, type Id, type TemplateDetail, type TemplateFiles, type TemplateSummary } from '@pageflow/shared'
import { assertOwner } from '../http/context'
import { invalid, notFound } from '../http/errors'
import { alreadyGone, bestMatches, copyName, trashItem, type TrashRow } from '../library/common'
import { liveProject } from '../projects/rows'
import type { Services, Templates } from '../services'
import { newId, nowIso } from '../util'
import { assertValidTemplate, templateIssues } from './fit'
import { readRetired, readSamples, sampleHash } from './samples'
import { purgeTemplate, Versions } from './versions'

interface SummaryRow {
  id: Id
  name: string
  description: string
  category: string
  updated_at: string
  created_by: Id
  has_draft: number
  latest_id: Id | null
  project_count: number
}
interface DraftRow {
  draft_files: string | null
  draft_updated_at: string | null
  draft_updated_by: Id | null
  draft_rev: number
}

/** Drafts are left out on purpose: a list must not read them. */
const SUMMARY = `
WITH used AS (
  SELECT v.template_id, count(*) AS n FROM projects p JOIN template_versions v ON v.id = p.template_version_id
  WHERE p.deleted_at IS NULL GROUP BY v.template_id
)
SELECT t.id, t.name, t.description, t.category, t.updated_at, t.created_by,
  t.draft_files IS NOT NULL AS has_draft,
  (SELECT v.id FROM template_versions v WHERE v.template_id = t.id AND v.project_id IS NULL ORDER BY v.number DESC LIMIT 1) AS latest_id,
  coalesce(used.n, 0) AS project_count
FROM templates t LEFT JOIN used ON used.template_id = t.id
WHERE t.deleted_at IS NULL`

const ADDED_SAMPLES = 'templates.samples'

export function createTemplates(s: Services): Templates {
  const { db, bus, audit } = s
  const versions = new Versions(db)

  const toSummary = (row: SummaryRow): Omit<TemplateSummary, 'latest'> => ({
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    updatedAt: row.updated_at,
    createdBy: row.created_by,
    projectCount: row.project_count,
    hasDraft: row.has_draft === 1,
  })
  function draftOf(id: Id): DraftRow {
    const row = db.one<DraftRow>('SELECT draft_files, draft_updated_at, draft_updated_by, draft_rev FROM templates WHERE id = ? AND deleted_at IS NULL', id)
    if (!row) throw notFound('template')
    return row
  }
  const filesOf = (draft: DraftRow) => (draft.draft_files === null ? null : (JSON.parse(draft.draft_files) as TemplateFiles))
  function detail(id: Id): TemplateDetail {
    const row = db.one<SummaryRow>(`${SUMMARY} AND t.id = ?`, id)
    if (!row) throw notFound('template')
    const draft = draftOf(id)
    const files = filesOf(draft)
    return {
      ...toSummary(row),
      latest: row.latest_id === null ? null : versions.find(row.latest_id),
      versions: versions.ofTemplate(id),
      draft: files && draft.draft_updated_at && draft.draft_updated_by ? { files, updatedAt: draft.draft_updated_at, updatedBy: draft.draft_updated_by } : null,
      draftRev: draft.draft_rev,
    }
  }
  /** Runs a change to a template that exists and announces it. */
  const change = (id: Id, fn: (draft: DraftRow) => void): TemplateDetail =>
    db.tx(() => {
      fn(draftOf(id))
      bus.change('templates', id)
      return detail(id)
    })
  const clean = (d: { name: string; description: string; category: string }) => {
    const name = d.name.trim()
    if (!name) throw invalid({ name: 'Enter a name.' })
    return { name, description: d.description.trim(), category: d.category.trim() || 'Other' }
  }
  function insert(userId: Id, details: { name: string; description: string; category: string }, draft: TemplateFiles | null): Id {
    const id = newId('tpl')
    const at = nowIso()
    db.insert('templates', {
      id,
      ...clean(details),
      draft_files: draft && JSON.stringify(draft),
      draft_updated_at: draft && at,
      draft_updated_by: draft && userId,
      draft_rev: 1,
      created_by: userId,
      created_at: at,
      updated_at: at,
    })
    bus.change('templates', id)
    return id
  }

  const trash = (id: Id, userId: Id, actorId: Id | null) => {
    db.run('UPDATE templates SET deleted_at = ?, deleted_by = ? WHERE id = ?', nowIso(), userId, id)
    audit.record(actorId, 'template.deleted', { kind: 'template', id })
    bus.change('templates', id)
    bus.change('trash')
  }
  /** Samples that no longer ship go to the Trash, unless someone made one their own. Returns their slugs. */
  function retireSamples(ownerId: Id, added: string[]): string[] {
    const retired = [...readRetired(s.config.samplesDir)].filter(([slug]) => added.includes(slug))
    if (retired.length === 0) return []
    const hashes = new Set(retired.map(([, hash]) => hash))
    const untouched = db.all<{ id: Id }>(`SELECT t.id FROM templates t WHERE t.deleted_at IS NULL AND t.draft_files IS NULL
      AND (SELECT count(*) FROM template_versions v WHERE v.template_id = t.id AND v.project_id IS NULL) = 1`)
    for (const { id } of untouched) {
      const template = detail(id)
      if (template.latest && hashes.has(sampleHash({ ...template, files: template.latest.files }))) trash(id, ownerId, null)
    }
    return retired.map(([slug]) => slug)
  }
  const syncSamples = (ownerId: Id): number =>
    db.tx(() => {
      const added = db.setting<string[]>(ADDED_SAMPLES) ?? []
      const missing = readSamples(s.config.samplesDir).filter((sample) => !added.includes(sample.slug))
      for (const { slug, files: read, ...details } of missing) {
        const files = read()
        const problem = templateIssues(s.media, files).find((i) => i.severity === 'error')
        if (problem) throw new Error(`The sample template “${slug}” isn’t valid: ${problem.message}`)
        versions.add({ templateId: insert(ownerId, details, null), number: 1, notes: 'First version.', files, projectId: null, userId: ownerId })
      }
      const retired = retireSamples(ownerId, added)
      // Remembered by name, so a sample someone deleted doesn't come back, and one they took out of the Trash stays.
      if (missing.length + retired.length > 0) db.setSetting(ADDED_SAMPLES, [...added.filter((slug) => !retired.includes(slug)), ...missing.map((m) => m.slug)])
      return missing.length
    })
  // An update can bring other samples.
  s.lifecycle.onStart('sample templates', () => {
    const owner = s.users.owner()
    if (owner) syncSamples(owner.id)
  })

  return {
    findVersion: (id) => versions.find(id),
    list() {
      const rows = db.all<SummaryRow>(`${SUMMARY} ORDER BY t.updated_at DESC, t.rowid DESC`)
      const latest = new Map(versions.summaries(rows.flatMap((r) => r.latest_id ?? [])).map((v) => [v.templateId, v]))
      return rows.map((row) => ({ ...toSummary(row), latest: latest.get(row.id) ?? null }))
    },
    get: (_actor, id) => detail(id),
    version(_actor, id) {
      const version = versions.find(id)
      if (!version) throw new ApiError('not_found', 'This template version doesn’t exist.')
      return version
    },
    create: (actor, { files, ...details }) => db.tx(() => detail(insert(actor.userId, details, files ?? blankTemplate))),
    updateDetails: (_actor, id, patch) =>
      change(id, () => {
        const row = db.one<{ name: string; description: string; category: string }>('SELECT name, description, category FROM templates WHERE id = ?', id)!
        const next = clean({ name: patch.name ?? row.name, description: patch.description ?? row.description, category: patch.category ?? row.category })
        // Projects are shown with the name of their template.
        if (next.name !== row.name) bus.change('projects')
        db.run('UPDATE templates SET name = ?, description = ?, category = ?, updated_at = ? WHERE id = ?', next.name, next.description, next.category, nowIso(), id)
      }),
    validate: (_actor, files) => templateIssues(s.media, files),
    saveDraft: (actor, { templateId, rev, files }) =>
      change(templateId, (draft) => {
        if (draft.draft_rev !== rev) throw new ApiError('conflict', 'Someone else changed this template while you were editing.')
        const at = nowIso()
        db.run('UPDATE templates SET draft_files = ?, draft_updated_at = ?, draft_updated_by = ?, draft_rev = draft_rev + 1, updated_at = ? WHERE id = ?', JSON.stringify(files), at, actor.userId, at, templateId)
      }),
    discardDraft: (_actor, id) =>
      change(id, () => void db.run('UPDATE templates SET draft_files = NULL, draft_updated_at = NULL, draft_updated_by = NULL, draft_rev = draft_rev + 1 WHERE id = ?', id)),
    publishVersion: (actor, id, notes) =>
      change(id, (draft) => {
        const files = filesOf(draft)
        if (!files) throw new ApiError('invalid', 'There are no changes to publish.')
        assertValidTemplate(s.media, files)
        const { last } = db.one<{ last: number }>('SELECT coalesce(max(number), 0) AS last FROM template_versions WHERE template_id = ? AND project_id IS NULL', id)!
        const version = versions.add({ templateId: id, number: last + 1, notes: notes.trim(), files, projectId: null, userId: actor.userId })
        audit.record(actor.userId, 'template.published', { kind: 'template', id }, { versionId: version.id })
        db.run('UPDATE templates SET draft_files = NULL, draft_updated_at = NULL, draft_updated_by = NULL, draft_rev = draft_rev + 1, updated_at = ? WHERE id = ?', nowIso(), id)
      }),
    duplicate: (actor, id) =>
      db.tx(() => {
        const source = detail(id)
        return detail(insert(actor.userId, { ...source, name: copyName(source.name) }, source.draft?.files ?? source.latest?.files ?? blankTemplate))
      }),
    remove: (actor, id) =>
      db.tx(() => {
        draftOf(id)
        trash(id, actor.userId, actor.userId)
      }),
    createProjectVersion: (actor, { projectId, baseVersionId, files }) =>
      db.tx(() => {
        const project = liveProject(db, projectId)
        const base = project.template_version_id === null ? null : versions.find(project.template_version_id)
        if (!base) throw new ApiError('invalid', 'Choose a template first.')
        if (project.building) throw new ApiError('conflict', 'Wait for the build to finish.')
        if (base.id !== baseVersionId) throw new ApiError('conflict', 'This project’s template changed while you were editing. Open it again before you make your changes.')
        assertValidTemplate(s.media, files)
        const version = versions.add({ templateId: base.templateId, number: base.number, notes: `Only for ${project.name}`, files, projectId, userId: actor.userId })
        s.projects.changeTemplate(actor, { projectId, versionId: version.id, summary: 'Changed the template for this project', runId: null })
        return version
      }),

    addSamples: syncSamples,

    trashed: () =>
      db.all<TrashRow>('SELECT id, name AS label, deleted_at, deleted_by FROM templates WHERE deleted_at IS NOT NULL AND deleted_by IS NOT NULL').map((row) => trashItem('template', row)),
    restore: (actor, id) =>
      db.tx(() => {
        if (db.run('UPDATE templates SET deleted_at = NULL, deleted_by = NULL WHERE id = ? AND deleted_at IS NOT NULL AND deleted_by IS NOT NULL', id) === 0) throw alreadyGone()
        audit.record(actor.userId, 'template.restored', { kind: 'template', id })
        bus.change('templates', id)
        bus.change('trash')
      }),
    purge: (actor, id) =>
      db.tx(() => {
        if (actor) assertOwner(actor)
        if (!db.one('SELECT 1 FROM templates WHERE id = ? AND deleted_at IS NOT NULL AND deleted_by IS NOT NULL', id)) throw alreadyGone()
        purgeTemplate(db, id)
        audit.record(actor?.userId ?? null, 'template.purged', { kind: 'template', id })
        bus.change('templates', id)
        bus.change('trash')
      }),
    search: (text, limit) =>
      bestMatches(db.all<{ id: Id; name: string; category: string }>('SELECT id, name, category FROM templates WHERE deleted_at IS NULL ORDER BY updated_at DESC, rowid DESC'), text, limit)
        .map((t) => ({ kind: 'template', id: t.id, label: t.name, hint: t.category })),
  }
}
