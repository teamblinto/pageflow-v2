import { blankTemplate, conformsToTemplate, fillTemplate, readTemplate, validateContent, validateTemplate, type ThreadDetail } from '@pageflow/shared'
import { describe, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { planEdit } from './aiEdit'
import { setDev } from './dev'
import { sampleTemplates } from './templates'

const signIn = (who = 'maya') => api.auth.signIn({ email: `${who}@fieldnote.example`, password: 'pageflow' })
const settled = async (threadId: string): Promise<ThreadDetail> => {
  await vi.waitFor(async () => expect((await api.threads.get(threadId)).activeRun?.status ?? 'idle').toMatch(/idle|waiting/), { timeout: 8000, interval: 50 })
  return api.threads.get(threadId)
}
const textOf = (thread: ThreadDetail) => (thread.messages.at(-1)?.parts ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('')

describe('templates', () => {
  it.each([...sampleTemplates.map((t) => [t.slug, t.files] as const), ['blank', blankTemplate] as const])('%s is valid and self-contained', (_slug, files) => {
    expect(validateTemplate(files).filter((i) => i.severity === 'error')).toEqual([])
  })
  it('rejects external files and network code', () => {
    const issues = validateTemplate({ ...blankTemplate, 'styles.css': '@import url(x.css);\na{background:url(https://x.example/a.png)}', 'script.js': 'fetch("/x")' })
    expect(issues.map((i) => `${i.file}:${i.line}`)).toEqual(['styles.css:1', 'styles.css:2', 'script.js:1'])
  })
})

describe('seed', () => {
  it('only contains content that fits its template', async () => {
    await signIn()
    for (const summary of await api.projects.list()) {
      const project = await api.projects.get(summary.id)
      const { templateVersion: version, content } = project
      if (!version || !content) continue
      expect(validateContent(version.manifest, content), project.name).toEqual([])
      expect(conformsToTemplate(fillTemplate(version.files, content), version.files, content)).toBe(true)
    }
    const status = Object.fromEntries((await api.projects.list()).map((p) => [p.name, p.status]))
    expect(status).toMatchObject({ 'Harbour & Oak': 'ready', 'Ledgerly launch page': 'ready', 'Northline Physio': 'ready', 'Studio Solène': 'ready', 'Plain Day 2027': 'needs_attention' })
  })
})

describe('people working at the same time', () => {
  it('refuses a template draft based on an older one', async () => {
    await signIn()
    const { id, draftRev } = await api.templates.create({ name: 'Shared', description: '', category: 'Other' })
    const first = await api.templates.saveDraft({ templateId: id, rev: draftRev, files: { ...blankTemplate, 'script.js': '// one' } })
    await expect(api.templates.saveDraft({ templateId: id, rev: draftRev, files: blankTemplate })).rejects.toMatchObject({ code: 'conflict' })
    expect((await api.templates.get(id)).draft?.files['script.js']).toBe('// one')
    expect((await api.templates.saveDraft({ templateId: id, rev: first.draftRev, files: blankTemplate })).draftRev).toBe(first.draftRev + 1)
  })
  it('refuses setup changes based on an older draft', async () => {
    await signIn()
    const { id, draftRev } = await api.projects.create({ prompt: '' })
    await api.projects.updateDraft({ projectId: id, rev: draftRev, patch: { name: 'One' } })
    await expect(api.projects.updateDraft({ projectId: id, rev: draftRev, patch: { name: 'Two' } })).rejects.toMatchObject({ code: 'conflict' })
    expect(await api.projects.get(id)).toMatchObject({ name: 'One', draftRev: draftRev + 1 })
  })
  it('refuses a project’s template based on an older one', async () => {
    await signIn()
    const { id, templateVersion } = await api.projects.get('prj_harbour')
    const { files, id: baseVersionId } = templateVersion!
    const first = await api.templates.createProjectVersion({ projectId: id, baseVersionId, files })
    await expect(api.templates.createProjectVersion({ projectId: id, baseVersionId, files })).rejects.toMatchObject({ code: 'conflict' })
    expect((await api.projects.get(id)).templateVersion?.id).toBe(first.id)
  })
})

describe('lists', () => {
  it('leave out answers and files, which are read one at a time', async () => {
    await signIn()
    const [response] = await api.forms.submissions('form_brief')
    expect(Object.keys(response!).sort()).toEqual(['createdAt', 'formId', 'formVersionId', 'id', 'label', 'usedByProjectIds'])
    expect((await api.forms.submission(response!.id)).answers).not.toEqual({})
    const [template] = await api.templates.list()
    const detail = await api.templates.get(template!.id)
    for (const version of [template!.latest!, ...detail.versions]) expect(version).not.toHaveProperty('files')
    expect(await api.templates.version(detail.versions[0]!.id)).toEqual(detail.latest)
  })
})

describe('setup', () => {
  it('drops the response when another form is chosen, and only then', async () => {
    await signIn()
    const { draftRev, brief } = await api.projects.get('prj_wren')
    const same = await api.projects.updateDraft({ projectId: 'prj_wren', rev: draftRev, patch: { formId: brief.formId } })
    expect(same.brief).toEqual(brief)
    const other = await api.projects.updateDraft({ projectId: 'prj_wren', rev: same.draftRev, patch: { formId: 'form_event' } })
    expect(other.brief).toMatchObject({ formId: 'form_event', submissionId: null, answers: [] })
  })
})

describe('AI requests', () => {
  it('continues a stopped change on a copied project without rebuilding the page', async () => {
    await signIn()
    const source = (await api.projects.list()).find((p) => p.name === 'Studio Solène')!
    const copy = await api.projects.duplicate(source.id)
    const thread = copy.buildThreadId!
    const sent = await api.threads.send(thread, { text: 'Make the headline shorter', refs: [], modelId: '' })
    await api.threads.stop(sent.activeRun!.id)
    const stopped = await settled(thread)
    expect(stopped.lastRun).toMatchObject({ kind: 'change', status: 'stopped' })
    await api.threads.continueRun(stopped.lastRun!.id)
    await settled(thread)
    expect((await api.projects.revisions(copy.id)).map((r) => r.kind)).toEqual(['request', 'copy'])
  })
  it('uses what the model offers, counts what each reply used, and goes on with another model', async () => {
    await signIn()
    const created = await api.threads.create({ text: 'Hello', refs: [], modelId: 'claude-opus', effort: 'low', fast: true })
    expect(created.lastRun).toMatchObject({ modelId: 'claude-opus', effort: 'low', fast: true, usage: null })
    expect(created.usage).toMatchObject({ reported: 0, unreported: 0 })
    const first = await settled(created.id)
    expect(first.usage).toMatchObject({ reported: 1, outputTokens: first.lastRun!.usage!.outputTokens })
    const sent = await api.threads.send(created.id, { text: 'And again', refs: [], modelId: 'a-model-that-is-gone', effort: 'odd' })
    expect(sent.lastRun).toMatchObject({ modelId: 'claude-opus', effort: 'high', fast: false })
    await api.threads.stop(sent.lastRun!.id)
    await settled(created.id)
    await api.threads.continueRun(sent.lastRun!.id, { modelId: 'claude-sonnet' })
    const last = await settled(created.id)
    expect(last.lastRun).toMatchObject({ modelId: 'claude-sonnet', effort: 'medium' })
    expect(last.lastRun!.usage!.context!.used).toBeGreaterThan(first.lastRun!.usage!.context!.used)
  })
  it('can show a plan that is used up', async () => {
    await signIn()
    setDev({ plan: 'limited' })
    expect((await api.ai.connections())[0]).toMatchObject({ name: 'Claude', status: 'limited' })
    expect((await api.ai.limits())[0]?.windows[0]).toMatchObject({ usedPercent: 100 })
    expect((await api.ai.models()).some((m) => m.available)).toBe(false)
    await expect(api.threads.create({ text: 'Hi', refs: [], modelId: 'claude-opus' })).rejects.toMatchObject({ code: 'ai_limit' })
  })
  it('understands its own suggestion for every optional section', () => {
    for (const { files } of sampleTemplates) {
      const { manifest, sample } = readTemplate(files['index.html'])
      for (const s of manifest.sections.filter((x) => x.optional)) expect(planEdit(manifest, sample, `Hide “${s.label}”`).content?.hiddenSections, s.label).toEqual([...sample.hiddenSections, s.key])
    }
  })
})

describe('project flow', () => {
  it('builds, refines without touching template code, publishes and restores', async () => {
    await signIn()
    const draft = await api.projects.create({ prompt: 'Build it' })
    const named = await api.projects.updateDraft({ projectId: draft.id, rev: draft.draftRev, patch: { submissionId: 'sub_brightwell' } })
    const [template] = await api.templates.list()
    const ready = await api.projects.updateDraft({ projectId: draft.id, rev: named.draftRev, patch: { templateVersionId: template!.latest!.id } })
    expect(ready.name).toBe('Brightwell Solar')
    const building = await api.projects.confirmBuild(draft.id)
    expect((await api.projects.confirmBuild(draft.id)).buildThreadId).toBe(building.buildThreadId)
    await settled(building.buildThreadId!)
    const built = await api.projects.get(draft.id)
    expect(built.status).toBe('ready')
    expect(built.content?.slots['hero.title']).toBe('Solar at a fixed price, fitted in two days')

    await api.threads.send(building.buildThreadId!, { text: 'Make the headline shorter', refs: [], modelId: 'claude-opus' })
    await settled(building.buildThreadId!)
    const refined = await api.projects.get(draft.id)
    expect(refined.content?.slots['hero.title']).toBe('Solar at a fixed price')
    expect(refined.templateVersion?.files).toEqual(built.templateVersion?.files)

    await api.threads.send(building.buildThreadId!, { text: 'Add a pricing table', refs: [], modelId: 'claude-opus' })
    expect(textOf(await settled(building.buildThreadId!))).toContain('can only change its content')
    expect((await api.projects.get(draft.id)).rev).toBe(refined.rev)

    const link = await api.publishing.publish(draft.id, { slug: 'brightwell', visibility: 'private', noindex: true })
    expect(link.displayUrl).toBe('pf.example.com/brightwell')
    await api.projects.restoreRevision(draft.id, built.rev)
    expect((await api.publishing.get(draft.id))?.hasChanges).toBe(true)
  })

  it('rejects stale and oversized writes', async () => {
    await signIn()
    const project = await api.projects.get('prj_northline')
    const content = project.content!
    await expect(api.projects.updateContent({ projectId: project.id, rev: project.rev - 1, content, summary: 'x' })).rejects.toMatchObject({ code: 'conflict' })
    const long = { ...content, slots: { ...content.slots, 'hero.title': 'x'.repeat(500) } }
    await expect(api.projects.updateContent({ projectId: project.id, rev: project.rev, content: long, summary: 'x' })).rejects.toMatchObject({ code: 'invalid' })
  })
})

describe('access', () => {
  it('lets a setup link create the owner once', async () => {
    const input = { token: 'owner-setup', workspaceName: 'New Studio', name: 'Ada', email: 'ada@example.com', password: 'long enough' }
    expect(await api.auth.createOwner(input)).toMatchObject({ role: 'owner', email: 'ada@example.com' })
    expect((await api.workspace.get()).name).toBe('New Studio')
    await expect(api.auth.checkSetupToken('owner-setup')).rejects.toMatchObject({ code: 'expired' })
    await expect(api.auth.createOwner(input)).rejects.toMatchObject({ code: 'expired' })
  })
  it('shows previews to members only', async () => {
    await expect(api.previews.create({ kind: 'files', files: blankTemplate })).rejects.toMatchObject({ code: 'unauthenticated' })
    await signIn()
    const { url } = await api.previews.create({ kind: 'project', projectId: 'prj_harbour', rev: 2 })
    expect(await (await fetch(url)).text()).toContain('Kitchens built once')
    await expect(api.previews.create({ kind: 'project', projectId: 'prj_harbour', rev: 9 })).rejects.toMatchObject({ code: 'not_found' })
  })
  it('keeps owner actions and chats away from members', async () => {
    await signIn('theo')
    await expect(api.members.invite('a@b.example')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(api.workspace.update({ name: 'x' })).rejects.toMatchObject({ code: 'forbidden' })
    await expect(api.threads.get('th_chat_1')).rejects.toMatchObject({ code: 'not_found' })
  })
  it('asks for a password before changing the AI sign-in', async () => {
    await signIn()
    await expect(api.ai.disconnect('claude')).rejects.toMatchObject({ code: 'reauth_required' })
    await api.auth.reauthenticate('pageflow')
    await api.ai.disconnect('claude')
    await expect(api.threads.create({ text: 'Hi', refs: [], modelId: 'claude-opus' })).rejects.toMatchObject({ code: 'ai_unavailable' })
  })
})

describe('general chat', () => {
  it('publishes only after confirmation', async () => {
    await signIn()
    const refs = [{ kind: 'project' as const, id: 'prj_solene', label: 'Studio Solène' }]
    const { id } = await api.threads.create({ text: 'Publish @Studio Solène publicly', refs, modelId: 'claude-opus' })
    const thread = await settled(id)
    expect(await api.publishing.get('prj_solene')).toBeNull()
    const card = thread.messages.at(-1)?.parts.find((p) => p.type === 'confirmation')
    if (card?.type !== 'confirmation') throw new Error('No confirmation')
    await api.threads.decide(card.id, true)
    await settled(id)
    expect((await api.publishing.get('prj_solene'))?.visibility).toBe('public')
    await expect(api.threads.decide(card.id, true)).rejects.toMatchObject({ code: 'expired' })
  })
})
