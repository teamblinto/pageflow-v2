import { blankTemplate, readTemplate, type Id, type PageCheck, type PageContent, type TemplateFiles, type TemplateVersion } from '@pageflow/shared'
import { createFakeProvider } from '../../test/fakeProvider'
import { setup, type TestContext } from '../../test/helpers'
import { notFound } from '../http/errors'
import type { Media, MediaFile, Projects, Renderer, RenderInput, RenderResult, Services, Templates } from '../services'
import { newId, nowIso } from '../util'

/** For tests only: projects on real tables, without the modules that normally write them. */
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
/** `a`, `b` and `c` exist. */
export const image = (letter: string) => `${letter.repeat(64)}.png`
export const pdf = `${'d'.repeat(64)}.pdf`
export const CLEAN: RenderResult = { overflow: 0, overflowSection: null, brokenImages: [], scriptErrors: [], height: 900, screenshot: null }

type Slots = PageContent['slots']
export interface TestPages extends TestContext {
  /** What Chromium was asked, and what it says. An error is thrown. */
  renders: { calls: RenderInput[]; answer: (input: RenderInput) => RenderResult | Error | Promise<RenderResult> }
  addProject: (o?: { name?: string; files?: TemplateFiles; slots?: Slots; status?: string }) => Id
  /** A new revision, like an edit. */
  edit: (projectId: Id, slots: Slots) => number
  versionOf: (projectId: Id) => TemplateVersion
}

export function setupPages(o: { env?: Record<string, string> } = {}): TestPages {
  const files = new Map<string, MediaFile>()
  const addFile = (name: string, mime: string) => files.set(name, { name, url: `/media/${name}`, mime, bytes: PNG.length, width: 1, height: 1 })
  for (const letter of ['a', 'b', 'c']) addFile(image(letter), 'image/png')
  addFile(pdf, 'application/pdf')
  const media: Media = { save: () => Promise.reject(new Error('not used')), find: (name) => files.get(name) ?? null, read: () => Promise.resolve(PNG) }
  const renders: TestPages['renders'] = { calls: [], answer: () => CLEAN }
  const renderer: Renderer = {
    available: () => Promise.resolve(true),
    async render(input) {
      renders.calls.push(input)
      const result = await renders.answer(input)
      if (result instanceof Error) throw result
      return result
    },
  }

  const findVersion = (id: Id): TemplateVersion | null => {
    const row = t.db.one<{ files: string; project_id: Id | null; template_id: Id }>('SELECT * FROM template_versions WHERE id = ?', id)
    if (!row) return null
    const source = JSON.parse(row.files) as TemplateFiles
    return { id, templateId: row.template_id, number: 1, notes: '', files: source, ...readTemplate(source['index.html']), createdAt: nowIso(), createdBy: t.owner.userId, projectId: row.project_id }
  }
  const projects: Pick<Projects, 'revision' | 'recordBrowserChecks'> = {
    revision(projectId, rev) {
      const row = t.db.one<{ content: string; template_version_id: Id }>(
        'SELECT r.content, r.template_version_id FROM project_revisions r JOIN projects p ON p.id = r.project_id WHERE r.project_id = ? AND r.rev = ? AND p.deleted_at IS NULL',
        projectId,
        rev,
      )
      if (!row) throw notFound('revision')
      return { content: JSON.parse(row.content) as PageContent, version: findVersion(row.template_version_id)! }
    },
    recordBrowserChecks(projectId: Id, rev: number, checks: PageCheck[]) {
      const status = checks.some((c) => c.severity === 'error') ? 'needs_attention' : 'ready'
      t.db.run('UPDATE projects SET checked_rev = ?, checks = ?, status = ? WHERE id = ? AND rev = ?', rev, JSON.stringify(checks), status, projectId, rev)
    },
  }
  const templates: Pick<Templates, 'findVersion'> = { findVersion }
  const replace: Partial<Services> = { media, projects: projects as Projects, templates: templates as Templates, renderer }
  // The real one starts a process, which can outlive a short test.
  const t = setup({ replace, providers: [createFakeProvider()], ...o })

  const saveRevision = (projectId: Id, rev: number, versionId: Id, content: PageContent) =>
    t.db.insert('project_revisions', { project_id: projectId, rev, content: JSON.stringify(content), template_version_id: versionId, summary: '', kind: 'edit', user_id: t.owner.userId, created_at: nowIso() })
  const pages: Omit<TestPages, keyof TestContext> = {
    renders,
    addProject({ name = 'Northwind Clinic', files: source = blankTemplate, slots = {}, status = 'ready' } = {}) {
      const [templateId, versionId, projectId] = [newId('tpl'), newId('tv'), newId('prj')]
      const by = { created_by: t.owner.userId, created_at: nowIso() }
      const { manifest, sample } = readTemplate(source['index.html'])
      const content: PageContent = { ...sample, slots: { ...sample.slots, ...slots } }
      t.db.tx(() => {
        t.db.insert('templates', { id: templateId, name: 'T', description: '', category: '', draft_rev: 0, updated_at: nowIso(), ...by })
        t.db.insert('template_versions', { id: versionId, template_id: templateId, number: 1, notes: '', files: JSON.stringify(source), manifest: JSON.stringify(manifest), sample: JSON.stringify(sample), skeleton_hash: '', ...by })
        t.db.insert('projects', { id: projectId, name, status, step: 'review', brief: '{}', template_version_id: versionId, content: JSON.stringify(content), rev: 1, draft_rev: 0, checks: '[]', updated_by: t.owner.userId, updated_at: nowIso(), ...by })
        saveRevision(projectId, 1, versionId, content)
      })
      return projectId
    },
    edit(projectId, slots) {
      const row = t.db.one<{ rev: number; content: string; template_version_id: Id }>('SELECT rev, content, template_version_id FROM projects WHERE id = ?', projectId)!
      const old = JSON.parse(row.content) as PageContent
      const content = { ...old, slots: { ...old.slots, ...slots } }
      t.db.run('UPDATE projects SET rev = rev + 1, content = ? WHERE id = ?', JSON.stringify(content), projectId)
      saveRevision(projectId, row.rev + 1, row.template_version_id, content)
      return row.rev + 1
    },
    versionOf: (projectId) => findVersion(t.db.one<{ template_version_id: Id }>('SELECT template_version_id FROM projects WHERE id = ?', projectId)!.template_version_id)!,
  }
  return Object.assign(t, pages)
}

/** A template with a picture, code inside the HTML and forms. */
export const richTemplate: TemplateFiles = {
  'index.html': `<!doctype html><html lang="en"><head><title data-pf-text="meta.title">Sample</title><link rel="stylesheet" href="styles.css"><script>document.documentElement.className = 'js'</script></head><body>
<section data-pf-section="hero"><h1 data-pf-text="hero.title">Title</h1><img data-pf-image="hero.image" data-pf-label="Main picture" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""><a data-pf-link="hero.link" href="#">Go</a></section>
<form action="https://forms.example.com/send;a"><button formaction="https://other.example.com/x">Send</button></form><form action="http://plain.example.com/"></form><form action="/here"></form>
<script src="script.js"></script></body></html>`,
  'styles.css': 'h1 { color: rgb(0, 128, 128) }',
  'script.js': "document.body.dataset.ran = 'yes'",
}
