import { readTemplate, type Id, type PageContent, type SlotManifest, type TemplateFiles, type TemplateVersion, type TemplateVersionSummary } from '@pageflow/shared'
import type { Db } from '../db'
import { newId, nowIso } from '../util'
import { nestingChecked, skeletonHash } from './fit'

interface VersionRow {
  id: Id
  template_id: Id
  number: number
  notes: string
  files: string
  manifest: string
  sample: string
  project_id: Id | null
  created_by: Id
  created_at: string
}

/** Characters of JSON to keep parsed. Enough for hundreds of ordinary templates. */
const CACHE_SIZE = 48_000_000

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    Object.values(value).forEach(freeze)
  }
  return value
}
const toSummary = (row: Omit<VersionRow, 'files' | 'manifest' | 'sample'>): TemplateVersionSummary => ({
  id: row.id,
  templateId: row.template_id,
  number: row.number,
  notes: row.notes,
  createdAt: row.created_at,
  createdBy: row.created_by,
  projectId: row.project_id,
})
const parse = (row: VersionRow): TemplateVersion => ({
  ...toSummary(row),
  files: JSON.parse(row.files) as TemplateFiles,
  manifest: JSON.parse(row.manifest) as SlotManifest,
  sample: JSON.parse(row.sample) as PageContent,
})

/**
 * Template versions never change, so they are parsed once and shared by every caller.
 * They are frozen for the same reason. The database still decides whether one exists.
 */
export class Versions {
  readonly #parsed = new Map<Id, { version: TemplateVersion; size: number }>()
  /** A row's last columns come after its files, so even these few words are worth keeping. */
  readonly #summaries = new Map<Id, TemplateVersionSummary>()
  #size = 0
  constructor(private readonly db: Db) {}

  find(id: Id): TemplateVersion | null {
    return this.db.one('SELECT 1 FROM template_versions WHERE id = ?', id) ? (this.load([id])[0] ?? null) : null
  }
  /** In the order of `ids`, with one query for everything that isn't parsed yet. */
  load(ids: Id[]): TemplateVersion[] {
    const found = new Map<Id, TemplateVersion>()
    for (const id of ids) {
      const hit = this.#parsed.get(id)
      if (!hit) continue
      found.set(id, hit.version)
      // Moves it to the end: the front is what goes first.
      this.#parsed.delete(id)
      this.#parsed.set(id, hit)
    }
    const missing = ids.filter((id) => !found.has(id))
    if (missing.length > 0)
      for (const row of this.db.all<VersionRow>(
        'SELECT id, template_id, number, notes, files, manifest, sample, project_id, created_by, created_at FROM template_versions WHERE id IN (SELECT value FROM json_each(?))',
        JSON.stringify(missing),
      ))
        found.set(row.id, this.#keep(row))
    return ids.flatMap((id) => found.get(id) ?? [])
  }
  /** For lists: in the order of `ids`, and without their files. */
  summaries(ids: Id[]): TemplateVersionSummary[] {
    const missing = ids.filter((id) => !this.#summaries.has(id))
    if (missing.length > 0)
      for (const row of this.db.all<VersionRow>('SELECT id, template_id, number, notes, project_id, created_by, created_at FROM template_versions WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(missing)))
        this.#summaries.set(row.id, Object.freeze(toSummary(row)))
    return ids.flatMap((id) => this.#summaries.get(id) ?? [])
  }
  /** Versions anyone can use, newest first. */
  ofTemplate(templateId: Id): TemplateVersionSummary[] {
    const rows = this.db.all<{ id: Id }>('SELECT id FROM template_versions WHERE template_id = ? AND project_id IS NULL ORDER BY number DESC', templateId)
    return this.summaries(rows.map((r) => r.id))
  }
  /** The files must have passed validation. */
  add(v: { templateId: Id; number: number; notes: string; files: TemplateFiles; projectId: Id | null; userId: Id }): TemplateVersion {
    const id = newId('tv')
    const { manifest, sample } = nestingChecked(() => readTemplate(v.files['index.html']))
    this.db.insert('template_versions', {
      id,
      template_id: v.templateId,
      number: v.number,
      notes: v.notes,
      files: JSON.stringify(v.files),
      manifest: JSON.stringify(manifest),
      sample: JSON.stringify(sample),
      skeleton_hash: nestingChecked(() => skeletonHash(v.files['index.html'])),
      project_id: v.projectId,
      created_by: v.userId,
      created_at: nowIso(),
    })
    return this.load([id])[0]!
  }

  #keep(row: VersionRow): TemplateVersion {
    const entry = { version: freeze(parse(row)), size: row.files.length + row.manifest.length + row.sample.length }
    this.#parsed.set(row.id, entry)
    this.#size += entry.size
    for (const [id, { size }] of this.#parsed) {
      if (this.#size <= CACHE_SIZE) break
      this.#parsed.delete(id)
      this.#size -= size
    }
    return entry.version
  }
}

/** Gives a copied project its own copy of a project-only version. */
export function copyVersion(db: Db, versionId: Id, projectId: Id, userId: Id): Id {
  const id = newId('tv')
  db.run(
    `INSERT INTO template_versions (id, template_id, number, notes, files, manifest, sample, skeleton_hash, project_id, created_by, created_at)
     SELECT ?, template_id, number, notes, files, manifest, sample, skeleton_hash, ?, ?, ? FROM template_versions WHERE id = ?`,
    id, projectId, userId, nowIso(), versionId,
  )
  return id
}

/**
 * Deletes a template for good, except for versions that a project uses or has in its history.
 * While there are any, the template's row stays without `deleted_by`: no longer in the trash,
 * and gone once the last of those projects is.
 */
export function purgeTemplate(db: Db, templateId: Id): void {
  db.run(
    `DELETE FROM template_versions WHERE template_id = ?
       AND id NOT IN (SELECT template_version_id FROM projects WHERE template_version_id IS NOT NULL)
       AND id NOT IN (SELECT template_version_id FROM project_revisions)`,
    templateId,
  )
  if (db.one('SELECT 1 FROM template_versions WHERE template_id = ?', templateId))
    db.run('UPDATE templates SET deleted_by = NULL, draft_files = NULL, draft_updated_at = NULL, draft_updated_by = NULL WHERE id = ?', templateId)
  else db.run('DELETE FROM templates WHERE id = ?', templateId)
}
export function purgeUnusedTemplates(db: Db): void {
  for (const { id } of db.all<{ id: Id }>('SELECT id FROM templates WHERE deleted_at IS NOT NULL AND deleted_by IS NULL')) purgeTemplate(db, id)
}
