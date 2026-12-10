import { ApiError, blankTemplate, type ApiErrorCode, type Id, type PageContent, type ProjectDetail, type TemplateFiles, type TrashItem } from '@pageflow/shared'
import { vi } from 'vitest'
import { setup, type TestContext } from '../../test/helpers'
import { saveWorkspaceSettings } from '../members/settings'
import type { Media, Preview, Services, Threads } from '../services'
import { newId, nowIso } from '../util'

/** Only for tests: real templates, projects and library, with neighbours that write the rows the real ones would. */

export const IMAGE = `${'a'.repeat(64)}.webp`
export const PDF = `${'b'.repeat(64)}.pdf`
export const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA='

/** The blank template with every kind of slot: an optional section, rich text, an image, and images in a list. */
export const files = (extra = '', pixel = PIXEL): TemplateFiles => ({
  ...blankTemplate,
  'index.html': blankTemplate['index.html'].replace(
    '</main>',
    `<section data-pf-section="story" data-pf-optional>
      <p data-pf-rich="story.body" data-pf-max="200">Tell <strong>your</strong> story.</p>
      <a href="#top"><span data-pf-rich="story.more">Read more</span></a>
      <img data-pf-image="story.image" src="${pixel}" alt="A sample picture">
      <ul data-pf-list="story.team" data-pf-min="1" data-pf-max-items="3"><li><img data-pf-image="photo" src="${pixel}" alt="Someone"><b data-pf-text="name">Sam</b></li></ul>
    </section>${extra}</main>`,
  ),
})

/** Real copy in every place, so the page passes its checks. */
export const filled = (title = 'Solar at a fixed price'): PageContent => ({
  slots: {
    'meta.title': 'Brightwell Solar',
    'meta.description': 'Solar panels at a fixed price.',
    'hero.title': title,
    'hero.text': 'Panels fitted in two days.',
    'hero.cta.link': { href: 'https://brightwell.example' },
    'hero.cta.label': 'Get a quote',
    'features.title': 'Why Brightwell',
    'features.items': ['Fast', 'Fixed price', 'Local'].map((name) => ({ name, body: `${name}, always.` })),
    'story.body': 'We started in <em>2009</em>.',
    'story.more': 'Our history',
    'story.image': { src: `/media/${IMAGE}`, alt: 'The team' },
    'story.team': [{ name: 'Ada', photo: { src: `/media/${IMAGE}`, alt: 'Ada' } }],
  },
  hiddenSections: [],
  variables: { '--brand': '#166534' },
})
export const withSlots = (content: PageContent, slots: PageContent['slots']): PageContent => ({ ...content, slots: { ...content.slots, ...slots } })

function neighbours() {
  let t: TestContext | null = null
  const db = () => t!.db
  const openBuild = vi.fn<Threads['openBuild']>((actor, { projectId, title, prompt }) => {
    const id = newId('th')
    db().insert('threads', { id, kind: 'build', project_id: projectId, owner_id: actor.userId, title, created_at: nowIso(), updated_at: nowIso() })
    if (prompt !== null) addRun(t!, projectId)
    return id
  })
  const types: Record<string, string> = { [IMAGE]: 'image/webp', [PDF]: 'application/pdf' }
  return {
    connect: (context: TestContext) => void (t = context),
    openBuild,
    checkSoon: vi.fn<Preview['checkSoon']>(),
    stopRuns: vi.fn<Threads['stopRuns']>(),
    find: (name: string) => (types[name] ? { name, url: `/media/${name}`, mime: types[name], bytes: 1, width: 1, height: 1 } : null),
    unpublish: (_actor: unknown, id: Id) => void db().run('UPDATE page_links SET live_publication_id = NULL WHERE project_id = ?', id),
  }
}
export type Kit = TestContext & Pick<ReturnType<typeof neighbours>, 'openBuild' | 'checkSoon' | 'stopRuns'>

export function kit(replace: Partial<Services> = {}): Kit {
  const { connect, openBuild, checkSoon, stopRuns, find, unpublish } = neighbours()
  const t = setup({
    replace: {
      media: { find } as unknown as Media,
      previews: { checkSoon } as unknown as Preview,
      threads: { openBuild, stopRuns } as unknown as Threads,
      publishing: { unpublish } as unknown as Services['publishing'],
      forms: { trashed: (): TrashItem[] => [], search: () => [] } as unknown as Services['forms'],
      ...replace,
    },
  })
  connect(t)
  saveWorkspaceSettings(t.db, { defaultPrompt: 'The default prompt.' })
  return Object.assign(t, { openBuild, checkSoon, stopRuns })
}

/** A queued run in the project's thread. */
export function addRun(t: TestContext, projectId: Id, kind = 'build'): Id {
  const id = newId('run')
  t.db.run('INSERT INTO runs (id, thread_id, kind, status, model_id, started_by, started_at) SELECT ?, id, ?, ?, ?, owner_id, ? FROM threads WHERE project_id = ?', id, kind, 'queued', 'test', nowIso(), projectId)
  return id
}
export const activeRun = (t: TestContext, projectId: Id): Id =>
  t.db.one<{ id: Id }>("SELECT r.id FROM runs r JOIN threads t ON t.id = r.thread_id WHERE t.project_id = ? AND r.status = 'queued'", projectId)!.id
export function endRun(t: TestContext, projectId: Id, outcome: Parameters<TestContext['projects']['settle']>[1]): Promise<ProjectDetail> {
  t.db.run("UPDATE runs SET status = ? WHERE status = 'queued' AND thread_id = (SELECT id FROM threads WHERE project_id = ?)", outcome === 'finished' ? 'done' : outcome, projectId)
  t.projects.settle(projectId, outcome)
  return Promise.resolve(t.projects.get(t.member, projectId))
}

/** A published template. */
export async function addTemplate(t: TestContext, name = 'Plain', from = files()) {
  const { id } = await t.templates.create(t.member, { name, description: '', category: 'Services', files: from })
  const { latest, ...rest } = await t.templates.publishVersion(t.member, id, 'First')
  return { ...rest, latest: latest! }
}
/** Changes a project's own template, starting from the version it has now. */
export const ownVersion = async (t: TestContext, projectId: Id, next: TemplateFiles) =>
  t.templates.createProjectVersion(t.member, { projectId, baseVersionId: (await t.projects.get(t.member, projectId)).templateVersion!.id, files: next })
export async function draftWith(t: TestContext, versionId: Id): Promise<ProjectDetail> {
  const project = await t.projects.create(t.member, { prompt: 'Build it' })
  return t.projects.updateDraft(t.member, { projectId: project.id, rev: project.draftRev, patch: { templateVersionId: versionId, name: 'Brightwell' } })
}
/** A project whose first build wrote one revision and ended. */
export async function builtWith(t: TestContext, versionId: Id, content = filled()): Promise<ProjectDetail> {
  const { id } = await draftWith(t, versionId)
  await t.projects.confirmBuild(t.member, id)
  t.projects.writeContent(t.member, { projectId: id, rev: 0, content, summary: 'Hero', kind: 'build', runId: activeRun(t, id) })
  return endRun(t, id, 'finished')
}

/** A response to its own form. Returns both ids. */
export function addSubmission(t: TestContext, label: string): { id: Id; formId: Id } {
  const [id, formId, versionId] = [newId('sub'), newId('frm'), newId('fv')]
  const by = { created_by: t.owner.userId, created_at: nowIso() }
  const fields = [['name', 'short_text'], ['about', 'section'], ['logo', 'file'], ['empty', 'short_text']].map(([key, type]) => ({ id: key, type, label: `The ${key}`, help: '', required: false }))
  const schema = JSON.stringify({ title: 'Brief', description: '', submitLabel: 'Send', thanksMessage: '', fields })
  const answers = JSON.stringify({ name: label, logo: [{ name: 'logo.png', size: 1, type: 'image/webp', url: `/media/${IMAGE}` }], empty: '' })
  t.db.insert('forms', { id: formId, public_id: formId, status: 'open', draft: schema, rev: 1, updated_at: nowIso(), ...by })
  t.db.insert('form_versions', { id: versionId, form_id: formId, number: 1, schema, ...by })
  t.db.insert('submissions', { id, form_id: formId, form_version_id: versionId, answers, label, created_at: nowIso() })
  return { id, formId }
}
/** Publishes a revision the way the publishing module stores it. */
export function publishRow(t: TestContext, projectId: Id, rev: number): void {
  const id = newId('pub')
  t.db.insert('publications', { id, project_id: projectId, rev, title: '', html: '', css: '', js: '', media: '[]', created_by: t.owner.userId, created_at: nowIso() })
  t.db.insert('page_links', { project_id: projectId, slug: 'brightwell', visibility: 'private', noindex: 1, live_publication_id: id, created_at: nowIso(), updated_at: nowIso() })
}

/** The refusal `fn` ends in. Anything that isn't an `ApiError` fails the test. */
export async function problem(fn: () => unknown): Promise<{ code: ApiErrorCode; message: string; fields: Record<string, string> }> {
  try {
    await fn()
  } catch (e) {
    if (e instanceof ApiError) return { code: e.code, message: e.message, fields: e.fields }
    throw e
  }
  throw new Error('Expected this to be refused.')
}
export const audited = (t: TestContext) => t.db.all<{ action: string; actor_id: Id | null }>('SELECT action, actor_id FROM audit_log ORDER BY id')
