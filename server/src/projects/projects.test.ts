import { ApiError, MAX, type PageCheck, type PageContent, type ProjectDraftPatch, type SlotValue } from '@pageflow/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { call } from '../../test/helpers'
import { activeRun, addRun, addSubmission, addTemplate, audited, builtWith, draftWith, endRun, files, filled, IMAGE, kit, ownVersion, PDF, PIXEL, problem, publishRow, withSlots, type Kit } from '../library/testkit'

let t: Kit
beforeEach(() => void (t = kit()))
afterEach(() => t.cleanup())
const extraTitle = '<h2 data-pf-text="extra.title">Extra</h2>'
const found = (id: string): PageCheck => ({ id, severity: 'error', message: 'Wider than the screen.', slot: null })

describe('setup', () => {
  it('starts with the given or the default prompt', async () => {
    expect(await call(t, t.member, 'projects.create', { prompt: ' A page ' })).toMatchObject({
      name: 'A page', status: 'draft', step: 'brief', brief: { prompt: 'A page', answers: [] }, rev: 0, draftRev: 1, buildThreadId: null,
    })
    expect(await call(t, t.member, 'projects.create', { prompt: '  ' })).toMatchObject({ name: 'Untitled project', brief: { prompt: 'The default prompt.' } })
  })

  it.each([
    ['A page for Dr. Novak’s clinic in Graz. It should feel calm.', 'A page for Dr. Novak’s clinic in Graz'],
    ['\n # Summer sale!\nFor returning customers', 'Summer sale'],
    ['Build a landing page for a family bakery that delivers sourdough bread, and more', 'Build a landing page for a family bakery that delivers'],
    ['用一句话介绍我们的诊所。然后再说别的。', '用一句话介绍我们的诊所'],
    ['😀'.repeat(40) + 'x', '😀'.repeat(30)],
    [`a${'😀'.repeat(40)}`, `a${'😀'.repeat(29)}`],
    ['See acme.com for the tone', 'See acme.com for the tone'],
    ['...', 'Untitled project'],
    ['The default prompt.', 'Untitled project'],
  ])('names a project after its request: %s', async (prompt, name) => {
    expect((await t.projects.create(t.member, { prompt })).name).toBe(name)
  })

  it('keeps the name up to date with the request until there is a client or a name', async () => {
    let project = await t.projects.create(t.member, { prompt: '' })
    const named = async (patch: ProjectDraftPatch) => (project = await t.projects.updateDraft(t.member, { projectId: project.id, rev: project.draftRev, patch })).name
    expect(await named({ prompt: 'A bak' })).toBe('A bak')
    expect(await named({ prompt: 'A bakery. Warm.' })).toBe('A bakery')
    const response = addSubmission(t, 'Brightwell')
    expect(await named({ submissionId: response.id })).toBe('Brightwell')
    expect(await named({ prompt: 'A solar page' })).toBe('Brightwell')
    expect(await named({ submissionId: null })).toBe('A solar page')
    expect(await named({ name: 'Mine', submissionId: response.id })).toBe('Mine')
    expect(await named({ prompt: 'Something else' })).toBe('Mine')
  })

  it('drops a response with the form it belongs to', async () => {
    const [first, second] = [addSubmission(t, 'Brightwell'), addSubmission(t, 'Solène')]
    let project = await t.projects.create(t.member, { prompt: 'A page' })
    const update = async (patch: ProjectDraftPatch) => (project = await t.projects.updateDraft(t.member, { projectId: project.id, rev: project.draftRev, patch }))
    const own = [{ id: 'fact', label: 'Fact', value: 'Written by hand' }]
    await update({ answers: own })
    expect((await update({ formId: first.formId })).brief.answers).toEqual(own)
    await update({ submissionId: first.id })
    expect((await update({ formId: first.formId, prompt: 'x' })).brief.submissionId).toBe(first.id)
    expect(await update({ formId: second.formId })).toMatchObject({ name: 'x', clientName: null, brief: { formId: second.formId, submissionId: null, answers: [] } })
    expect((await update({ submissionId: second.id })).name).toBe('Solène')
    const both = await update({ formId: first.formId, submissionId: first.id })
    expect(both).toMatchObject({ name: 'Brightwell', brief: { formId: first.formId, submissionId: first.id, answers: [{ value: 'Brightwell' }, { value: 'logo.png' }] } })
  })

  it('can save the longest response there can be', async () => {
    const { id, formId } = addSubmission(t, 'Long')
    const option = (n: number) => `${n} `.padEnd(MAX.option, 'x')
    const options = Array.from({ length: MAX.options }, (_, n) => option(n))
    const fields = Array.from({ length: MAX.questions }, (_, n) => ({ id: `q${n}`, type: 'checkboxes', label: 'l'.repeat(MAX.questionLabel), help: '', required: false, options }))
    t.db.run('UPDATE form_versions SET schema = ? WHERE form_id = ?', JSON.stringify({ title: '', description: '', submitLabel: '', thanksMessage: '', fields }), formId)
    t.db.run('UPDATE submissions SET answers = ? WHERE id = ?', JSON.stringify(Object.fromEntries(fields.map((f) => [f.id, options]))), id)
    const project = await t.projects.create(t.member, { prompt: 'x' })
    const chosen = await call(t, t.member, 'projects.updateDraft', { projectId: project.id, rev: project.draftRev, patch: { submissionId: id } })
    expect(chosen.brief.answers).toHaveLength(MAX.questions)
    const saved = await call(t, t.member, 'projects.updateDraft', { projectId: project.id, rev: chosen.draftRev, patch: { answers: chosen.brief.answers } })
    expect(saved.brief).toEqual(chosen.brief)
  })

  it('copies a response into the brief and names the project after the client until someone names it', async () => {
    const [first, second] = [addSubmission(t, 'Brightwell'), addSubmission(t, 'Solène')]
    const { id } = await t.projects.create(t.member, { prompt: 'x' })
    const update = async (patch: ProjectDraftPatch) => t.projects.updateDraft(t.member, { projectId: id, rev: (await t.projects.get(t.member, id)).draftRev, patch })
    expect(await update({ submissionId: first.id })).toMatchObject({
      name: 'Brightwell',
      clientName: 'Brightwell',
      brief: { submissionId: first.id, formId: first.formId, answers: [{ id: 'name', label: 'The name', value: 'Brightwell' }, { id: 'logo', label: 'The logo', value: 'logo.png' }] },
    })
    const original = t.db.one('SELECT answers FROM submissions WHERE id = ?', first.id)
    expect((await update({ answers: [{ id: 'name', label: 'Name', value: 'Edited' }] })).brief.answers).toHaveLength(1)
    expect(t.db.one('SELECT answers FROM submissions WHERE id = ?', first.id)).toEqual(original)
    expect((await update({ submissionId: second.id })).name).toBe('Solène')
    await update({ name: 'My name' })
    expect((await update({ submissionId: first.id })).name).toBe('My name')
    expect(await update({ submissionId: null })).toMatchObject({ clientName: null, brief: { submissionId: null, answers: [] } })
    for (const key of ['submissionId', 'formId', 'templateVersionId']) {
      const refused = await problem(() => update({ [key]: 'none' }))
      expect([refused.code, Object.keys(refused.fields)]).toEqual(['invalid', [key]])
    }

    // A purged response leaves the copied answers and no broken reference.
    await update({ submissionId: second.id })
    t.db.run('DELETE FROM submissions WHERE id = ?', second.id)
    expect((await t.projects.get(t.member, id)).brief).toMatchObject({ submissionId: null, answers: [{ value: 'Solène' }, { value: 'logo.png' }] })
  })

  it('refuses stale drafts, and any draft once the build has started', async () => {
    const draft = await draftWith(t, (await addTemplate(t)).latest.id)
    const save = (prompt: string) => call(t, t.member, 'projects.updateDraft', { projectId: draft.id, rev: draft.draftRev, patch: { prompt } })
    const results = await Promise.allSettled([save('one'), save('two')])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await problem(() => save('three'))).toMatchObject({ code: 'conflict', message: 'Someone else changed this project while you were editing.' })
    await t.projects.confirmBuild(t.member, draft.id)
    expect(await problem(() => t.projects.updateDraft(t.member, { projectId: draft.id, rev: draft.draftRev + 1, patch: { prompt: 'late' } }))).toMatchObject({
      code: 'conflict', message: 'This project has already been built.',
    })
  })
})

describe('confirming a build', () => {
  it('starts one build, however often it is pressed', async () => {
    const draft = await draftWith(t, (await addTemplate(t)).latest.id)
    const [a, b] = await Promise.all([call(t, t.member, 'projects.confirmBuild', draft.id), call(t, t.owner, 'projects.confirmBuild', draft.id)])
    expect([a.status, b.status]).toEqual(['building', 'building'])
    expect(a.buildThreadId).toBe(b.buildThreadId)
    expect(t.openBuild.mock.calls.map(([, input]) => input)).toEqual([{ projectId: draft.id, title: 'Brightwell', prompt: 'Build it' }])
    await endRun(t, draft.id, 'finished')
    expect((await t.projects.confirmBuild(t.member, draft.id)).status).toBe('needs_attention')
    expect(t.openBuild).toHaveBeenCalledTimes(1)
  })

  it('changes nothing when AI can’t start', async () => {
    const draft = await draftWith(t, (await addTemplate(t)).latest.id)
    const events = vi.fn()
    t.bus.on(events)
    t.openBuild.mockImplementationOnce(() => {
      throw new ApiError('ai_limit', 'The plan limit is reached.')
    })
    expect(await problem(() => call(t, t.member, 'projects.confirmBuild', draft.id))).toMatchObject({ code: 'ai_limit' })
    expect(await t.projects.get(t.member, draft.id)).toEqual(draft)
    expect(events).not.toHaveBeenCalled()
    expect((await t.projects.confirmBuild(t.member, draft.id)).status).toBe('building')
  })

  it('needs a template that still exists and a prompt', async () => {
    const template = await addTemplate(t)
    const empty = await t.projects.create(t.member, { prompt: 'x' })
    expect(await problem(() => t.projects.confirmBuild(t.member, empty.id))).toMatchObject({ message: 'Choose a template first.' })
    const draft = await draftWith(t, template.latest.id)
    const blank = await t.projects.updateDraft(t.member, { projectId: draft.id, rev: draft.draftRev, patch: { prompt: ' ' } })
    expect(await problem(() => t.projects.confirmBuild(t.member, draft.id))).toMatchObject({ fields: { prompt: 'Describe what you want to build.' } })
    await t.projects.updateDraft(t.member, { projectId: draft.id, rev: blank.draftRev, patch: { prompt: 'ok' } })
    await t.templates.remove(t.member, template.id)
    expect(await problem(() => t.projects.confirmBuild(t.member, draft.id))).toMatchObject({ code: 'invalid', message: 'This template was deleted. Choose another one.' })
    expect(t.openBuild).not.toHaveBeenCalled()
  })
})

const write = (projectId: string, rev: number, content: PageContent, runId: string | null = null) => () =>
  t.projects.writeContent(t.member, { projectId, rev, content, summary: 'x', kind: runId ? 'request' : 'edit', runId })
describe('writing content', () => {
  it('gives the page to the build while one runs, and only to that run', async () => {
    const { latest } = await addTemplate(t)
    const { id } = await draftWith(t, latest.id)
    expect(await problem(write(id, 0, filled()))).toMatchObject({ code: 'invalid', message: 'This project hasn’t been built yet.' })
    await t.projects.confirmBuild(t.member, id)
    const other = await draftWith(t, latest.id)
    await t.projects.confirmBuild(t.member, other.id)
    for (const run of [null, 'run_none', activeRun(t, other.id)]) expect(await problem(write(id, 0, filled(), run))).toMatchObject({ code: 'conflict', message: 'Wait for the build to finish.' })
    expect(write(id, 0, filled(), activeRun(t, id))()).toMatchObject({ status: 'building', rev: 1, checks: [] })
    for (const fn of [
      () => t.projects.updateContent(t.member, { projectId: id, rev: 1, content: filled(), summary: '' }),
      () => t.projects.restoreRevision(t.member, id, 1),
      () => t.projects.changeTemplate(t.member, { projectId: id, versionId: latest.id, summary: '', runId: null }),
    ])
      expect(await problem(fn)).toMatchObject({ code: 'conflict', message: 'Wait for the build to finish.' })
    expect(await endRun(t, id, 'finished')).toMatchObject({ status: 'ready', rev: 1 })
    expect(t.checkSoon.mock.calls).toEqual([[id]])
  })

  it('counts a continued build from the moment it is queued', async () => {
    const { id } = await draftWith(t, (await addTemplate(t)).latest.id)
    await t.projects.confirmBuild(t.member, id)
    expect(await endRun(t, id, 'interrupted')).toMatchObject({ status: 'needs_attention', checks: [{ id: 'interrupted', message: 'The build was interrupted before it finished.' }] })
    const run = addRun(t, id)
    expect((await t.projects.list(t.member))[0]?.status).toBe('building')
    expect(await problem(write(id, 0, filled()))).toMatchObject({ code: 'conflict' })
    write(id, 0, filled(), run)()
    // Interrupted again: a page that looks finished still isn't.
    expect(await endRun(t, id, 'interrupted')).toMatchObject({ status: 'needs_attention', checks: [{ id: 'interrupted' }] })
    addRun(t, id)
    expect(await endRun(t, id, 'finished')).toMatchObject({ status: 'ready', checks: [] })
  })

  it('refuses stale and simultaneous writes', async () => {
    const { id } = await builtWith(t, (await addTemplate(t)).latest.id)
    const save = (title: string) => call(t, t.member, 'projects.updateContent', { projectId: id, rev: 1, content: filled(title), summary: title })
    const results = await Promise.allSettled([save('One'), save('Two')])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await problem(() => save('Three'))).toMatchObject({ code: 'conflict', message: 'The page changed while you were editing. Your text is still here, so check it and save again.' })
    const ai = await problem(write(id, 1, filled(), 'run_x'))
    expect([ai.code, ai.message]).toEqual(['conflict', 'The page is at revision 2, but this change was made on revision 1. Read the page again first.'])
    expect(await problem(write(id, 3, filled()))).toMatchObject({ code: 'conflict' })
    const history = await t.projects.revisions(t.member, id)
    expect(history.map((r) => [r.rev, r.kind, r.author.type])).toEqual([[2, 'edit', 'user'], [1, 'build', 'ai']])
    expect((await t.projects.get(t.member, id)).content).toEqual(history[0]?.content)
  })

  const items = (n: number) => Array.from({ length: n }, () => ({ name: 'A', body: 'B' }))
  const image = (src: string) => ({ src, alt: 'x' })
  const slot = (key: string, value: SlotValue) => withSlots(filled(), { [key]: value })
  it.each<[string, PageContent, string]>([
    ['a slot the template doesn’t have', slot('hero.price', 'x'), 'hero.price'],
    ['text where a list belongs', slot('features.items', 'x'), 'features.items'],
    ['a list where text belongs', slot('hero.title', items(3)), 'hero.title'],
    ['an image where a link belongs', slot('hero.cta.link', image(`/media/${IMAGE}`)), 'hero.cta.link'],
    ['text that is too long', slot('hero.title', 'x'.repeat(81)), 'hero.title'],
    ['empty text', slot('hero.title', ' '), 'hero.title'],
    ['too few items', slot('features.items', items(2)), 'features.items'],
    ['too many items', slot('features.items', items(7)), 'features.items'],
    ['a list item without one of its fields', slot('features.items', [...items(2), { name: 'A' }]), 'features.items[2].body'],
    ['a javascript: link', slot('hero.cta.link', { href: 'javascript:alert(1)' }), 'hero.cta.link'],
    ['a data: link', slot('hero.cta.link', { href: ' data:text/html,x' }), 'hero.cta.link'],
    ['an outside image', slot('story.image', image('https://x.example/a.png')), 'story.image'],
    ['an image that was never uploaded', slot('story.image', image(`/media/${'c'.repeat(64)}.webp`)), 'story.image'],
    ['a path that leaves the uploads', slot('story.image', image(`/media/../media/${IMAGE}`)), 'story.image'],
    ['a PDF as an image', slot('story.image', image(`/media/${PDF}`)), 'story.image'],
    ['image data of its own', slot('story.image', image('data:image/svg+xml,<svg/>')), 'story.image'],
    ['image data inside a list', slot('story.team', [{ name: 'A', photo: image('data:image/png;base64,AAAA') }]), 'story.team[0].photo'],
    ['image data in a hidden section', { ...slot('story.image', image('data:image/png;base64,AAAA')), hiddenSections: ['story'] }, 'story.image'],
    ['a link inside a link', slot('story.more', 'More <a href="https://x.example">here</a>'), 'story.more'],
    ['hiding a section that isn’t optional', { ...filled(), hiddenSections: ['hero'] }, 'hero'],
    ['hiding a section that doesn’t exist', { ...filled(), hiddenSections: ['nope'] }, 'nope'],
    ['an unknown style option', { ...filled(), variables: { '--evil': 'red' } }, '--evil'],
    ['a value outside the options', { ...filled(), variables: { '--brand': 'red;}body{display:none' } }, '--brand'],
  ])('refuses %s', async (_name, content, field) => {
    const project = await builtWith(t, (await addTemplate(t)).latest.id)
    const refused = await problem(write(project.id, 1, content))
    expect([refused.code, Object.keys(refused.fields)]).toEqual(['invalid', [field]])
    expect(await t.projects.get(t.member, project.id)).toEqual(project)
    expect(await t.projects.revisions(t.member, project.id)).toHaveLength(1)
  })

  it('accepts markup as harmless text, the template’s own pictures and hidden optional sections', async () => {
    const { latest } = await addTemplate(t)
    const { id } = await builtWith(t, latest.id)
    const content = withSlots(filled('</h1><script>alert(1)</script>'), {
      'story.body': 'Hi <img src=x onerror=alert(1)><script>x</script><a href="javascript:x">there</a>',
      'story.image': image(PIXEL),
    })
    expect(write(id, 1, content)()).toMatchObject({ rev: 2, status: 'ready' })
    expect(write(id, 2, { ...filled(), hiddenSections: ['story'] })()).toMatchObject({ rev: 3, status: 'ready' })
  })

  it('refuses text with thousands of nested tags instead of failing', async () => {
    const { id } = await builtWith(t, (await addTemplate(t)).latest.id)
    expect(await problem(write(id, 1, slot('story.body', `${'<b><i>'.repeat(3300)}x`)))).toMatchObject({ code: 'invalid', message: 'Body has too much formatting.' })
  })

  it('notices when the stored template isn’t the one that was published', async () => {
    const { id } = await builtWith(t, (await addTemplate(t)).latest.id)
    t.db.run('UPDATE template_versions SET skeleton_hash = ?', 'different')
    expect(await problem(write(id, 1, filled()))).toMatchObject({ code: 'invalid', message: 'The page no longer matches its template.' })
  })

  it('looks at the page again only after a write was committed', async () => {
    const { id } = await builtWith(t, (await addTemplate(t)).latest.id)
    t.checkSoon.mockClear()
    expect(() =>
      t.db.tx(() => {
        write(id, 1, filled('Two'))()
        throw new Error('undo')
      }),
    ).toThrow('undo')
    expect(t.checkSoon).not.toHaveBeenCalled()
    write(id, 1, filled('Two'))()
    expect(t.checkSoon.mock.calls).toEqual([[id]])
  })
})

describe('status and checks', () => {
  it('is ready only without errors', async () => {
    const { latest } = await addTemplate(t)
    const project = await builtWith(t, latest.id, latest.sample)
    expect(project.status).toBe('needs_attention')
    expect(project.checks.map((c) => c.id)).toContain('sample:hero.text')
    const fixed = await t.projects.updateContent(t.member, { projectId: project.id, rev: 1, content: filled(), summary: 'Real text' })
    expect([fixed.status, fixed.checks]).toEqual(['ready', []])
  })

  it('adds what the browser found to the revision it looked at', async () => {
    const { id } = await builtWith(t, (await addTemplate(t)).latest.id)
    t.projects.recordBrowserChecks(id, 0, [found('browser:old')])
    expect((await t.projects.get(t.member, id)).checks).toEqual([])
    t.projects.recordBrowserChecks(id, 1, [found('browser:overflow')])
    expect(await t.projects.get(t.member, id)).toMatchObject({ status: 'needs_attention', checks: [{ id: 'browser:overflow' }] })
    expect(t.db.one('SELECT checked_rev FROM projects')).toMatchObject({ checked_rev: 1 })
    t.projects.recordBrowserChecks(id, 1, [])
    expect(await t.projects.get(t.member, id)).toMatchObject({ status: 'ready', checks: [] })
    t.projects.recordBrowserChecks(id, 1, [found('browser:overflow')])
    expect(await t.projects.updateContent(t.member, { projectId: id, rev: 1, content: filled('Short'), summary: '' })).toMatchObject({ rev: 2, status: 'ready', checks: [] })
  })

  it('doesn’t end a build because the browser is done', async () => {
    const { id } = await draftWith(t, (await addTemplate(t)).latest.id)
    await t.projects.confirmBuild(t.member, id)
    t.projects.writeContent(t.member, { projectId: id, rev: 0, content: filled(), summary: 'x', kind: 'build', runId: activeRun(t, id) })
    t.projects.recordBrowserChecks(id, 1, [found('browser:overflow')])
    expect((await t.projects.get(t.member, id)).status).toBe('building')
    expect((await endRun(t, id, 'finished')).status).toBe('needs_attention')
  })

  it.each(['finished', 'stopped', 'failed', 'interrupted'] as const)('needs attention when a build ends (%s) without writing', async (outcome) => {
    const { id } = await draftWith(t, (await addTemplate(t)).latest.id)
    await t.projects.confirmBuild(t.member, id)
    expect(await endRun(t, id, outcome)).toMatchObject({ status: 'needs_attention', content: null })
  })

  it('doesn’t call the build interrupted because a later request was', async () => {
    const { id } = await builtWith(t, (await addTemplate(t)).latest.id)
    addRun(t, id, 'change')
    expect((await t.projects.get(t.member, id)).status).toBe('ready')
    expect(await endRun(t, id, 'interrupted')).toMatchObject({ status: 'ready', checks: [] })
  })
})

describe('history and templates', () => {
  it('restores a revision together with the template it was made for', async () => {
    const template = await addTemplate(t)
    const { id } = await builtWith(t, template.latest.id)
    const own = await ownVersion(t, id, files(extraTitle))
    const other = await addTemplate(t, 'Other', { ...files(), 'index.html': files()['index.html'].replace('hero.title', 'top.heading') })
    const moved = t.projects.changeTemplate(t.member, { projectId: id, versionId: other.latest.id, summary: 'Use Other', runId: null })
    expect(moved).toMatchObject({ rev: 3, templateName: 'Other', status: 'needs_attention' })
    expect([moved.content?.slots['hero.title'], moved.content?.slots['hero.text']]).toEqual([undefined, 'Panels fitted in two days.'])

    expect(await t.projects.restoreRevision(t.member, id, 1)).toMatchObject({ rev: 4, status: 'ready', templateVersion: { id: template.latest.id }, content: filled() })
    expect(await t.projects.restoreRevision(t.member, id, 2)).toMatchObject({ rev: 5, templateVersion: { id: own.id } })
    expect((await t.projects.revisions(t.member, id)).map((r) => [r.rev, r.kind, r.templateVersionId])).toEqual([
      [5, 'restore', own.id],
      [4, 'restore', template.latest.id],
      [3, 'template', other.latest.id],
      [2, 'template', own.id],
      [1, 'build', template.latest.id],
    ])
    expect((await t.projects.revisions(t.member, id))[1]?.summary).toBe('Restored “First build”')
    await t.projects.restoreRevision(t.member, id, 4)
    expect((await t.projects.revisions(t.member, id))[0]?.summary).toBe('Restored “First build”')
    await t.projects.updateContent(t.member, { projectId: id, rev: 6, content: filled('Long'), summary: 'Changed many sections, '.repeat(10) })
    await t.projects.restoreRevision(t.member, id, 7)
    expect((await t.projects.revisions(t.member, id))[0]?.summary).toBe('Restored “Changed many sections, Changed many sections, Changed many…”')
    expect(t.projects.revision(id, 3)).toMatchObject({ content: moved.content, version: { id: other.latest.id } })
    expect(await problem(() => t.projects.restoreRevision(t.member, id, 9))).toMatchObject({ code: 'not_found', message: 'This version doesn’t exist.' })
  })

  it('swaps the old template’s sample pictures for the new one’s', async () => {
    const one = await addTemplate(t)
    const src = 'data:image/png;base64,AAAA'
    const two = await addTemplate(t, 'Two', files('', src))
    const old = { src: PIXEL, alt: 'Ada' }
    const { id } = await builtWith(t, one.latest.id, withSlots(filled(), { 'story.image': old, 'story.team': [{ name: 'Ada', photo: old }] }))
    const { content } = t.projects.changeTemplate(t.member, { projectId: id, versionId: two.latest.id, summary: 'x', runId: null })
    expect([content?.slots['story.image'], content?.slots['story.team']]).toEqual([{ src, alt: 'A sample picture' }, [{ name: 'Ada', photo: { src, alt: 'Someone' } }]])
  })

  it('drops text that would break the new template', async () => {
    const { id } = await builtWith(t, (await addTemplate(t)).latest.id, withSlots(filled(), { 'story.body': 'See <a href="https://x.example">this</a>' }))
    const linked = files()['index.html'].replace(/<p (data-pf-rich="story.body".*?)<\/p>/, '<a href="#top"><span $1</span></a>')
    const version = await ownVersion(t, id, { ...files(), 'index.html': linked })
    expect(await t.projects.get(t.member, id)).toMatchObject({ rev: 2, content: { slots: { 'story.body': version.sample.slots['story.body'], 'story.more': 'Our history' } } })
  })

  it('finds what doesn’t fit on a large page at once, in a list too', async () => {
    const places = Array.from({ length: 240 }, (_, n) => `<a href="#top"><span data-pf-rich="big.s${n}">Sample ${n}</span><b>Locked</b></a>${'<p class="filler">Some locked text</p>'.repeat(60)}`)
    const list = '<div data-pf-list="big.list"><a href="#top"><span data-pf-rich="text">One</span><b>Locked</b></a></div>'
    const large = files(places.join('') + list)
    const link = 'See <a href="https://x.example">this</a>'
    const values = Object.fromEntries(places.map((_, n) => [`big.s${n}`, n % 2 ? link : 'Fine, <b>really</b>']))
    const items = [{ text: 'Fine' }, { text: link }]
    const { latest } = await addTemplate(t, 'Large', large)
    const { id } = await builtWith(t, latest.id, withSlots(latest.sample, { 'big.s0': 'Mine' }))
    const start = performance.now()
    const refused = await problem(write(id, 1, withSlots(latest.sample, { 'big.s3': link, 'big.list': items, 'big.s4': 'Fine, <b>really</b>' })))
    expect(Object.keys(refused.fields)).toEqual(['big.s3', 'big.list'])

    // The same text in places that allow links, moved to a template that doesn't.
    const open = { ...large, 'index.html': large['index.html'].replace(/<a href="#top">(<span data-pf-rich="(?:big\.s\d+|text)">.*?<\/b>)<\/a>/g, '<div>$1</div>') }
    const other = await addTemplate(t, 'Open', open)
    const from = await builtWith(t, other.latest.id, withSlots(other.latest.sample, { ...values, 'big.list': items }))
    const { content } = t.projects.changeTemplate(t.member, { projectId: from.id, versionId: latest.id, summary: 'x', runId: null })
    expect([0, 1, 2, 239].map((n) => content?.slots[`big.s${n}`])).toEqual(['Fine, <b>really</b>', 'Sample 1', 'Fine, <b>really</b>', 'Sample 239'])
    expect(content?.slots['big.list']).toEqual([{ text: 'One' }])
    expect(performance.now() - start).toBeLessThan(8000)
  })

  it('marks revisions that were published and shows what is live', async () => {
    const { id } = await builtWith(t, (await addTemplate(t)).latest.id)
    publishRow(t, id, 1)
    await t.projects.updateContent(t.member, { projectId: id, rev: 1, content: filled('New'), summary: 'New' })
    expect((await t.projects.revisions(t.member, id)).map((r) => [r.rev, r.published])).toEqual([[2, false], [1, true]])
    expect((await t.projects.list(t.member))[0]).toMatchObject({ publication: { state: 'private', slug: 'brightwell', hasChanges: true }, thumbnail: { rev: 2 }, templateName: 'Plain' })
  })
})

describe('copying', () => {
  it('copies the page with its own history, chat and template version, but never the link', async () => {
    const { id, buildThreadId } = await builtWith(t, (await addTemplate(t)).latest.id)
    const own = await ownVersion(t, id, files(extraTitle))
    publishRow(t, id, 2)
    const copy = await call(t, t.owner, 'projects.duplicate', id)
    expect(copy).toMatchObject({ name: 'Brightwell (copy)', rev: 1, publication: null, updatedBy: t.owner.userId, templateVersion: { projectId: copy.id, files: own.files } })
    expect(copy.templateVersion?.id).not.toBe(own.id)
    expect([null, buildThreadId]).not.toContain(copy.buildThreadId)
    expect(t.openBuild.mock.lastCall?.[1]).toEqual({ projectId: copy.id, title: 'Brightwell (copy)', prompt: null })
    expect(await t.projects.revisions(t.member, copy.id)).toMatchObject([{ rev: 1, kind: 'copy', summary: 'Copied from Brightwell', published: false }])

    // The original can go without taking anything from the copy.
    await t.projects.remove(t.member, id)
    t.projects.purge(t.owner, id)
    const content = withSlots(copy.content!, { 'hero.title': 'Mine' })
    expect(await t.projects.updateContent(t.member, { projectId: copy.id, rev: 1, content, summary: '' })).toMatchObject({ rev: 2, content })
  })

  it('keeps a draft a draft and an unfinished page unfinished', async () => {
    const { latest } = await addTemplate(t)
    const draft = await draftWith(t, latest.id)
    expect(await t.projects.duplicate(t.member, draft.id)).toMatchObject({ status: 'draft', rev: 0, buildThreadId: null, templateVersion: { id: latest.id }, brief: draft.brief })
    await t.projects.confirmBuild(t.member, draft.id)
    expect(await t.projects.duplicate(t.member, draft.id)).toMatchObject({ status: 'needs_attention', rev: 0 })
    t.projects.writeContent(t.member, { projectId: draft.id, rev: 0, content: filled(), summary: 'x', kind: 'build', runId: activeRun(t, draft.id) })
    expect(await t.projects.duplicate(t.member, draft.id)).toMatchObject({ status: 'needs_attention', rev: 1, checks: [{ id: 'interrupted' }] })
  })
})

describe('deleting', () => {
  it('takes the page offline, stops the AI and comes back unpublished', async () => {
    const { id } = await builtWith(t, (await addTemplate(t)).latest.id)
    publishRow(t, id, 1)
    await call(t, t.member, 'projects.remove', id)
    expect(t.stopRuns.mock.calls).toEqual([[{ projectId: id }]])
    expect(t.db.one('SELECT live_publication_id AS live FROM page_links')).toMatchObject({ live: null })
    for (const fn of [
      () => t.projects.get(t.member, id),
      () => t.projects.revision(id, 1),
      () => t.projects.revisions(t.member, id),
      () => t.projects.remove(t.member, id),
      () => t.projects.duplicate(t.member, id),
      () => t.projects.updateContent(t.member, { projectId: id, rev: 1, content: filled(), summary: '' }),
    ])
      expect(await problem(fn)).toMatchObject({ code: 'not_found' })
    expect(await t.projects.list(t.member)).toEqual([])
    t.projects.restore(t.owner, id)
    expect(await t.projects.get(t.member, id)).toMatchObject({ status: 'ready', publication: null, rev: 1 })
    expect(audited(t).slice(-2)).toEqual([{ action: 'project.deleted', actor_id: t.member.userId }, { action: 'project.restored', actor_id: t.owner.userId }])
  })

  it('comes back settled when it was deleted during a build', async () => {
    const { id } = await draftWith(t, (await addTemplate(t)).latest.id)
    await t.projects.confirmBuild(t.member, id)
    await t.projects.remove(t.member, id)
    t.db.run("UPDATE runs SET status = 'stopped'")
    t.projects.restore(t.member, id)
    expect((await t.projects.get(t.member, id)).status).toBe('needs_attention')
  })

  it('is purged with everything that belongs to it', async () => {
    const template = await addTemplate(t)
    const { id } = await builtWith(t, template.latest.id)
    await ownVersion(t, id, files(extraTitle))
    publishRow(t, id, 2)
    expect(await problem(() => t.projects.purge(t.owner, id))).toMatchObject({ code: 'not_found' })
    await t.projects.remove(t.member, id)
    expect(await problem(() => t.projects.purge(t.member, id))).toMatchObject({ code: 'forbidden' })
    const usage = await t.ai.usage(t.owner)
    expect(usage.find((u) => u.userId === t.member.userId)?.runs).toBe(1)
    t.projects.purge(t.owner, id)
    for (const table of ['projects', 'project_revisions', 'publications', 'page_links', 'threads', 'runs']) expect(t.db.all(`SELECT 1 FROM ${table}`), table).toEqual([])
    expect(await t.ai.usage(t.owner)).toEqual(usage)
    expect(t.db.all('SELECT id FROM template_versions').map((v) => (v as { id: string }).id)).toEqual([template.latest.id])
  })
})

it('tells the lists of responses and templates when a project starts or stops using one', async () => {
  const template = await addTemplate(t)
  const other = await addTemplate(t, 'Other')
  const response = addSubmission(t, 'Brightwell')
  let project = await t.projects.create(t.member, { prompt: 'x' })
  const topics = new Set<string>()
  t.bus.on((e) => void (e.kind === 'change' && topics.add(e.topic)))
  const announced = async (work: () => unknown) => {
    topics.clear()
    await work()
    return ['submissions', 'templates', 'projects'].filter((topic) => topics.has(topic))
  }
  const update = (patch: ProjectDraftPatch) => async () => (project = await t.projects.updateDraft(t.member, { projectId: project.id, rev: project.draftRev, patch }))
  const all = ['submissions', 'templates', 'projects']
  expect(await announced(update({ prompt: 'y' }))).toEqual(['projects'])
  expect(await announced(update({ submissionId: response.id }))).toEqual(['submissions', 'projects'])
  expect(await announced(update({ templateVersionId: template.latest.id }))).toEqual(['templates', 'projects'])
  expect(await announced(() => t.projects.duplicate(t.member, project.id))).toEqual(all)
  expect(await announced(() => t.projects.changeTemplate(t.member, { projectId: project.id, versionId: other.latest.id, summary: '', runId: null }))).toEqual(['templates', 'projects'])
  expect(await announced(() => t.projects.remove(t.member, project.id))).toEqual(all)
  expect(await announced(() => t.projects.restore(t.member, project.id))).toEqual(all)
  await t.projects.remove(t.member, project.id)
  expect(await announced(() => t.projects.purge(null, project.id))).toEqual(all)
  expect(await announced(() => t.templates.updateDetails(t.member, template.id, { name: 'Plainer' }))).toEqual(['templates', 'projects'])
  expect(await announced(() => t.templates.updateDetails(t.member, template.id, { description: 'Calm' }))).toEqual(['templates'])
})
