import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { blankTemplate, skeletonOf, type TemplateFiles } from '@pageflow/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTemplates } from '.'
import { call, tempDir } from '../../test/helpers'
import { addTemplate, audited, builtWith, draftWith, files, filled, kit, ownVersion, problem, type Kit } from '../library/testkit'
import { Lifecycle } from '../ops/lifecycle'
import { sha256 } from '../util'
import { sampleHash } from './samples'

let t: Kit
beforeEach(() => void (t = kit()))
afterEach(() => t.cleanup())
const html = (body: string): TemplateFiles => ({ ...blankTemplate, 'index.html': blankTemplate['index.html'].replace('</main>', `${body}</main>`) })

describe('drafts and versions', () => {
  it('publishes immutable versions with their manifest, sample and skeleton hash', async () => {
    const created = await call(t, t.member, 'templates.create', { name: ' Plain ', description: '', category: '' })
    expect(created).toMatchObject({ name: 'Plain', category: 'Other', latest: null, hasDraft: true, draftRev: 1, draft: { files: blankTemplate, updatedBy: t.member.userId } })
    const one = await call(t, t.member, 'templates.publishVersion', created.id, ' First ')
    expect(one).toMatchObject({ draft: null, hasDraft: false, draftRev: 2, latest: { number: 1, notes: 'First', files: blankTemplate, projectId: null } })
    expect(one.latest?.sample.slots['hero.title']).toBe('Say what you offer')
    expect(t.db.one('SELECT skeleton_hash AS hash FROM template_versions')).toMatchObject({ hash: sha256(skeletonOf(blankTemplate['index.html'])) })
    expect(await problem(() => t.templates.publishVersion(t.member, created.id, ''))).toMatchObject({ code: 'invalid', message: 'There are no changes to publish.' })

    await call(t, t.member, 'templates.saveDraft', { templateId: created.id, rev: 2, files: files() })
    const two = await call(t, t.owner, 'templates.publishVersion', created.id, 'Second')
    expect(two.versions.map((v) => [v.number, v.createdBy])).toEqual([[2, t.owner.userId], [1, t.member.userId]])
    expect(await call(t, t.member, 'templates.version', one.latest!.id)).toEqual(one.latest)
    // Nobody can change the copy that everyone shares.
    expect(() => Object.assign(t.templates.findVersion(one.latest!.id)!.files, { 'script.js': 'x' })).toThrow(TypeError)
  })

  it('refuses a draft based on an older one, also when two arrive together', async () => {
    const { id, draftRev } = await t.templates.create(t.member, { name: 'Shared', description: '', category: '' })
    const save = (text: string) => call(t, t.member, 'templates.saveDraft', { templateId: id, rev: draftRev, files: { ...blankTemplate, 'script.js': text } })
    const results = await Promise.allSettled([save('// one'), save('// two')])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find((r) => r.status === 'rejected')?.reason).toMatchObject({ code: 'conflict', message: 'Someone else changed this template while you were editing.' })
    // Discarding counts as a change too.
    const discarded = await t.templates.discardDraft(t.member, id)
    expect([discarded.draft, discarded.draftRev]).toEqual([null, draftRev + 2])
    expect(await problem(() => t.templates.saveDraft(t.member, { templateId: id, rev: draftRev + 1, files: blankTemplate }))).toMatchObject({ code: 'conflict' })
  })

  it.each([
    ['outside files', html('<img alt="" src="https://x.example/a.png">'), /External file/],
    ['network code', { ...blankTemplate, 'script.js': 'fetch("/x")' }, /network requests/],
    ['inline handlers', html('<p onclick="x()">a</p>'), /onclick/],
    ['a sample that is too long', html(`<p data-pf-text="long">${'x'.repeat(400)}</p>`), /sample content breaks a rule.*limit is 300/],
    ['a sample list that is too short', html('<ul data-pf-list="l" data-pf-min="2"><li data-pf-text="a">x</li></ul>'), /at least 2 items/],
    ['a sample picture that doesn’t exist', html('<img data-pf-image="pic" src="photo.jpg" alt="">'), /isn’t part of the template/],
    ['a sample upload that doesn’t exist', html('<img data-pf-image="pic" src="/media/nope.webp" alt="">'), /needs an uploaded image/],
    ['HTML that can’t be reproduced', html('<pre>\n\na</pre>'), /changes when a browser reads it/],
    ['thousands of nested tags', html('<div>'.repeat(20_000)), /too many elements, or too many inside each other/],
    ['tags that repeat in every paragraph', html(`<p>${Array.from({ length: 3000 }, (_, i) => `<b a${i}>`).join('')}</p>${'<p>x'.repeat(3000)}`), /too many elements, or too many inside each other/],
  ])('won’t publish %s', async (_name, bad, message) => {
    const { id } = await t.templates.create(t.member, { name: 'Bad', description: '', category: '', files: bad })
    const errors = (await t.templates.validate(t.member, bad)).filter((i) => i.severity === 'error')
    expect(errors[0]?.message).toMatch(message)
    expect(await problem(() => t.templates.publishVersion(t.member, id, ''))).toMatchObject({ code: 'invalid', message: errors[0]!.message })
    expect((await t.templates.get(t.member, id)).versions).toEqual([])
  })

  it('edits details and copies a template without its history', async () => {
    const { id } = await addTemplate(t)
    expect(await t.templates.updateDetails(t.member, id, { description: 'Calm' })).toMatchObject({ name: 'Plain', description: 'Calm', category: 'Services' })
    expect(await problem(() => t.templates.updateDetails(t.member, id, { name: ' ' }))).toMatchObject({ code: 'invalid', fields: { name: 'Enter a name.' } })
    expect(await t.templates.duplicate(t.owner, id)).toMatchObject({ name: 'Plain (copy)', description: 'Calm', versions: [], draft: { files: files() }, createdBy: t.owner.userId })
  })

  it('lists without a query per template', async () => {
    for (let i = 0; i < 4; i++) await addTemplate(t, `T${i}`)
    await draftWith(t, (await addTemplate(t, 'Used')).latest.id)
    const queries = [vi.spyOn(t.db, 'all'), vi.spyOn(t.db, 'one')]
    const list = await t.templates.list(t.member)
    expect(queries.flatMap((q) => q.mock.calls).length).toBeLessThanOrEqual(2)
    expect(list.map((x) => [x.name, x.projectCount, x.latest?.number])).toEqual([['Used', 1, 1], ['T3', 0, 1], ['T2', 0, 1], ['T1', 0, 1], ['T0', 0, 1]])
  })

  it('reads and sends files only of the version someone looks at', async () => {
    const { id, latest, draftRev } = await addTemplate(t, 'Plain', files('<p data-pf-text="old">Old</p>'))
    await t.templates.saveDraft(t.member, { templateId: id, rev: draftRev, files: files() })
    await t.templates.publishVersion(t.member, id, 'Second')
    // Broken on purpose: whoever reads these files fails.
    t.db.run("UPDATE template_versions SET files = 'x', manifest = 'x', sample = 'x' WHERE id = ?", latest.id)
    const fresh = createTemplates(t)
    const detail = await fresh.get(t.member, id)
    expect(detail.latest?.files).toEqual(files())
    const words = ['createdAt', 'createdBy', 'id', 'notes', 'number', 'projectId', 'templateId']
    expect(detail.versions.map((v) => [v.number, Object.keys(v).sort()])).toEqual([[2, words], [1, words]])
    t.db.run("UPDATE template_versions SET files = 'x'")
    const [listed] = await createTemplates(t).list(t.member)
    expect([listed?.latest?.number, Object.keys(listed!.latest!).sort()]).toEqual([2, words])
  })
})

describe('versions for one project', () => {
  const changed = files('<section data-pf-section="extra"><h2 data-pf-text="extra.title">Extra</h2></section>')

  it('belong to that project and stay out of the template', async () => {
    const template = await addTemplate(t)
    const project = await builtWith(t, template.latest.id)
    const version = await call(t, t.member, 'templates.createProjectVersion', { projectId: project.id, baseVersionId: template.latest.id, files: changed })
    expect(version).toMatchObject({ projectId: project.id, templateId: template.id, number: 1, notes: 'Only for Brightwell' })
    const detail = await t.templates.get(t.member, template.id)
    expect([detail.versions.length, detail.latest?.id, detail.projectCount]).toEqual([1, template.latest.id, 1])
    expect(await t.projects.get(t.member, project.id)).toMatchObject({
      rev: 2, templateVersion: { id: version.id }, content: { slots: { 'hero.title': 'Solar at a fixed price', 'extra.title': 'Extra' } },
    })
    expect((await t.projects.revisions(t.member, project.id))[0]).toMatchObject({ kind: 'template', templateVersionId: version.id, summary: 'Changed the template for this project' })
  })

  it('can’t be used by another project', async () => {
    const template = await addTemplate(t)
    const mine = await draftWith(t, template.latest.id)
    const version = await ownVersion(t, mine.id, changed)
    // A setup screen that was already open can't undo the choice unnoticed.
    expect(await t.projects.get(t.member, mine.id)).toMatchObject({ status: 'draft', rev: 0, draftRev: mine.draftRev + 1, templateVersion: { id: version.id } })
    const refused = { code: 'invalid', fields: { templateVersionId: 'This template version doesn’t exist.' } }
    const other = await draftWith(t, template.latest.id)
    expect(await problem(() => t.projects.updateDraft(t.member, { projectId: other.id, rev: other.draftRev, patch: { templateVersionId: version.id } }))).toMatchObject(refused)
    const built = await builtWith(t, template.latest.id)
    expect(await problem(() => t.projects.changeTemplate(t.owner, { projectId: built.id, versionId: version.id, summary: 'x', runId: null }))).toMatchObject(refused)
    expect((await t.projects.get(t.member, built.id)).rev).toBe(1)
  })

  it('keep what someone else changed in the meantime', async () => {
    const template = await addTemplate(t)
    const { id } = await builtWith(t, template.latest.id)
    const save = (as: typeof t.owner, text: string) => call(t, as, 'templates.createProjectVersion', { projectId: id, baseVersionId: template.latest.id, files: { ...changed, 'script.js': text } })
    const first = await save(t.member, '// member')
    expect(await problem(() => save(t.owner, '// owner'))).toMatchObject({ code: 'conflict', message: expect.stringContaining('changed while you were editing') as string })
    expect(await t.projects.get(t.member, id)).toMatchObject({ rev: 2, templateVersion: { id: first.id, files: { 'script.js': '// member' } } })
  })

  it('need a template, valid files and no running build', async () => {
    const template = await addTemplate(t)
    const empty = await t.projects.create(t.member, { prompt: 'x' })
    const make = (projectId: string, next = changed) => t.templates.createProjectVersion(t.member, { projectId, baseVersionId: template.latest.id, files: next })
    expect(await problem(() => make(empty.id))).toMatchObject({ code: 'invalid', message: 'Choose a template first.' })
    expect(await problem(() => make('prj_none'))).toMatchObject({ code: 'not_found' })
    const draft = await draftWith(t, template.latest.id)
    expect(await problem(() => make(draft.id, html('<iframe></iframe>')))).toMatchObject({ code: 'invalid' })
    await t.projects.confirmBuild(t.member, draft.id)
    expect(await problem(() => make(draft.id))).toMatchObject({ code: 'conflict', message: 'Wait for the build to finish.' })
    expect(t.db.all('SELECT 1 FROM template_versions')).toHaveLength(1)
  })
})

describe('samples', () => {
  it('adds the templates that ship with the app once, also after one was deleted for good', async () => {
    expect(t.templates.addSamples(t.owner.userId)).toBe(1)
    const list = await t.templates.list(t.member)
    expect(list).toMatchObject([{ name: 'Lead generation', hasDraft: false, latest: { number: 1 } }])
    await t.templates.remove(t.member, list[0]!.id)
    t.templates.purge(t.owner, list[0]!.id)
    expect(t.templates.addSamples(t.owner.userId)).toBe(0)
    expect(await t.templates.list(t.member)).toEqual([])
  })

  it('moves samples that no longer ship to the Trash once, unless someone changed them', async () => {
    const { dir, remove } = tempDir()
    const ship = (slugs: string[], retired: string[]) => {
      const details = (slug: string) => ({ name: slug, description: '', category: 'x' })
      writeFileSync(join(dir, 'samples.json'), JSON.stringify(slugs.map((slug) => ({ slug, ...details(slug) }))))
      writeFileSync(join(dir, 'retired.json'), JSON.stringify(Object.fromEntries(retired.map((slug) => [slug, sampleHash({ ...details(slug), files: blankTemplate })]))))
      for (const slug of slugs) {
        mkdirSync(join(dir, slug), { recursive: true })
        for (const [name, text] of Object.entries(blankTemplate)) writeFileSync(join(dir, slug, name), text)
      }
    }
    t.config.samplesDir = dir
    const old = ['used', 'renamed', 'drafted', 'republished']
    ship(old, [])
    t.templates.addSamples(t.owner.userId)
    const byName = new Map((await t.templates.list(t.member)).map((x) => [x.name, x]))
    const [used, renamed, drafted, republished] = old.map((name) => byName.get(name)!)
    const project = await draftWith(t, used!.latest!.id)
    const changed = { ...blankTemplate, 'script.js': '// ours' }
    await t.templates.updateDetails(t.member, renamed!.id, { name: 'Ours' })
    await t.templates.saveDraft(t.member, { templateId: drafted!.id, rev: 1, files: changed })
    await t.templates.saveDraft(t.member, { templateId: republished!.id, rev: 1, files: changed })
    await t.templates.publishVersion(t.member, republished!.id, '')
    const own = await t.templates.duplicate(t.member, used!.id)

    ship(['new'], old)
    const lifecycle = new Lifecycle(t.log)
    createTemplates({ ...t, lifecycle })
    await lifecycle.start()
    const names = async () => (await t.templates.list(t.member)).map((x) => x.name).sort()
    expect(await names()).toEqual(['Ours', 'drafted', 'new', 'republished', own.name].sort())
    expect(t.templates.trashed()).toMatchObject([{ id: used!.id, label: 'used' }])
    expect((await t.projects.get(t.member, project.id)).templateVersion?.id).toBe(used!.latest!.id)
    // Someone who wants it back keeps it.
    t.templates.restore(t.member, used!.id)
    expect(t.templates.addSamples(t.owner.userId)).toBe(0)
    expect(await names()).toContain('used')
    remove()
  })

  it('adds nothing when one of them is broken', async () => {
    const { dir, remove } = tempDir()
    writeFileSync(join(dir, 'samples.json'), JSON.stringify(['good', 'bad'].map((slug) => ({ slug, name: slug, description: '', category: 'x' }))))
    for (const slug of ['good', 'bad']) {
      mkdirSync(join(dir, slug))
      for (const [name, text] of Object.entries(blankTemplate)) writeFileSync(join(dir, slug, name), slug === 'bad' && name === 'script.js' ? 'fetch()' : text)
    }
    t.config.samplesDir = dir
    expect(() => t.templates.addSamples(t.owner.userId)).toThrow(/“bad” isn’t valid/)
    expect(await t.templates.list(t.member)).toEqual([])
    remove()
  })
})

it('keeps projects that use a deleted template working, also after it is purged', async () => {
  const template = await addTemplate(t)
  await t.templates.saveDraft(t.member, { templateId: template.id, rev: template.draftRev, files: files('<p data-pf-text="two">Two</p>') })
  const second = (await t.templates.publishVersion(t.member, template.id, 'Unused')).latest!
  const project = await builtWith(t, template.latest.id)
  await t.templates.remove(t.member, template.id)
  expect(await problem(() => t.templates.get(t.member, template.id))).toMatchObject({ code: 'not_found' })
  const another = await t.projects.create(t.member, { prompt: 'x' })
  expect(await problem(() => t.projects.updateDraft(t.member, { projectId: another.id, rev: another.draftRev, patch: { templateVersionId: second.id } }))).toMatchObject({
    fields: { templateVersionId: 'This template was deleted. Choose another one.' },
  })

  t.templates.purge(t.owner, template.id)
  expect(t.templates.trashed()).toEqual([])
  expect([t.templates.findVersion(second.id), t.templates.findVersion(template.latest.id)?.id]).toEqual([null, template.latest.id])
  expect(await problem(() => t.templates.restore(t.member, template.id))).toMatchObject({ code: 'not_found' })
  expect(await t.projects.updateContent(t.member, { projectId: project.id, rev: 1, content: filled('Still editable'), summary: 'x' })).toMatchObject({ rev: 2, templateName: 'Plain' })

  // The rest goes with the last project that needs it.
  await t.projects.remove(t.member, project.id)
  t.projects.purge(t.owner, project.id)
  expect(t.db.all('SELECT 1 FROM templates')).toEqual([])
  expect(audited(t).map((a) => a.action)).toEqual(['template.published', 'template.published', 'template.deleted', 'template.purged', 'project.deleted', 'project.purged'])
})
