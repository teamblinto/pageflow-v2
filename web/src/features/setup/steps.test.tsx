import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { useProject } from '@/api/queries'
import { renderApp, settle, signIn } from '@/test/ui'
import { BriefStep } from './BriefStep'
import { ReviewStep } from './ReviewStep'
import { TemplateStep } from './TemplateStep'
import { useSetupDraft } from './useSetupDraft'

vi.mock('@tanstack/react-router', () => ({ useBlocker: () => undefined, useNavigate: () => () => undefined, createLink: () => () => null, Link: () => null }))

// It draws whole pages in frames, which jsdom can't.
vi.mock('@/ui/PagePreview', () => ({ PageThumbnail: () => null, PagePreview: () => null }))

const ID = 'prj_wren'
type Shown = 'brief' | 'template' | 'review'
function Step({ step }: { step: Shown }) {
  const project = useProject(ID).data
  return project ? <Open {...{ project, step }} /> : null
}
function Open({ project, step }: { project: NonNullable<ReturnType<typeof useProject>['data']>; step: Shown }) {
  const draft = useSetupDraft(project)
  return (
    <>
      <p>{draft.status}</p>
      {step === 'brief' ? <BriefStep draft={draft} error={null} /> : step === 'template' ? <TemplateStep project={project} draft={draft} error={null} /> : <ReviewStep project={project} draft={draft} error={null} onChangeTemplate={() => undefined} />}
    </>
  )
}
const brief = async () => (await api.projects.get(ID)).brief
const saved = () => vi.waitFor(() => expect(screen.getByText('saved')).toBeTruthy(), { timeout: 3000 })
const editAnswer = async () => {
  const { draftRev, brief: now } = await api.projects.get(ID)
  await api.projects.updateDraft({ projectId: ID, rev: draftRev, patch: { answers: now.answers.map((a, i) => (i ? a : { ...a, value: 'Edited' })) } })
}
const chooseForm = async (id: string) => {
  const select = await screen.findByLabelText('Form')
  await settle(() => void fireEvent.change(select, { target: { value: id } }))
}

beforeEach(signIn)
afterEach(cleanup)

it('saves the project name while it is typed, and never an empty one', async () => {
  renderApp(<Step step="review" />)
  const name = await screen.findByLabelText<HTMLInputElement>('Project name')
  const type = (value: string) => fireEvent.change(name, { target: { value } })
  act(() => name.focus())
  type('Wren ')
  expect(screen.getByText('saving')).toBeTruthy()
  await saved()
  expect((await api.projects.get(ID)).name).toBe('Wren')
  // The space is still there for the next word.
  expect([name.value, document.activeElement]).toEqual(['Wren ', name])
  type('W')
  type('')
  act(() => name.blur())
  expect(name.value).toBe('Wren Coffee')
  await saved()
  expect((await api.projects.get(ID)).name).toBe('Wren Coffee')
})

it('chooses the template when there is only one', async () => {
  const [only] = await api.templates.list()
  renderApp(<Step step="template" />)
  await vi.waitFor(async () => expect((await api.projects.get(ID)).templateVersion?.id).toBe(only!.latest!.id))
  await vi.waitFor(() => expect(screen.getByRole<HTMLInputElement>('radio').checked).toBe(true))
})

it('leaves the choice open when there are more', async () => {
  const copy = await api.templates.duplicate('tpl_leadgen')
  await api.templates.publishVersion(copy.id, '')
  renderApp(<Step step="template" />)
  const radios = await screen.findAllByRole<HTMLInputElement>('radio')
  await settle(() => undefined)
  expect(radios.map((r) => r.checked)).toEqual([false, false])
  expect((await api.projects.get(ID)).templateVersion).toBeNull()
})

const pick = async (name: string) => {
  const radio = await screen.findByRole('radio', { name })
  await settle(() => void fireEvent.click(radio))
}

it('offers a template that was just created, and publishes its first version when it is chosen', async () => {
  const made = await api.templates.create({ name: 'Fresh', description: '', category: '' })
  expect((await api.templates.list()).map((t) => t.name)).toContain('Fresh')
  renderApp(<Step step="template" />)
  const radios = await screen.findAllByRole<HTMLInputElement>('radio')
  expect(radios).toHaveLength((await api.templates.list()).length)
  // Looking isn't choosing.
  expect((await api.templates.get(made.id)).latest).toBeNull()
  await pick('Fresh')
  await vi.waitFor(async () => expect((await api.projects.get(ID)).templateVersion).toMatchObject({ templateId: made.id, number: 1 }))
  await vi.waitFor(() => expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Fresh' }).checked).toBe(true))
  expect(await api.templates.get(made.id)).toMatchObject({ draft: null, latest: { number: 1 } })
})

it('never publishes the only template by itself', async () => {
  const made = await api.templates.create({ name: 'Fresh', description: '', category: '' })
  await api.templates.remove('tpl_leadgen')
  renderApp(<Step step="template" />)
  expect((await screen.findByRole<HTMLInputElement>('radio')).checked).toBe(false)
  await settle(() => undefined)
  expect((await api.templates.get(made.id)).latest).toBeNull()
})

it('says why an unfinished template can’t be used, and keeps the choice from before', async () => {
  await api.templates.create({ name: 'Broken', description: '', category: '', files: { 'index.html': '<p>No editable places</p>', 'styles.css': '', 'script.js': '' } })
  renderApp(<Step step="template" />)
  await pick('Lead generation')
  await vi.waitFor(async () => expect((await api.projects.get(ID)).templateVersion?.templateId).toBe('tpl_leadgen'))
  await pick('Broken')
  expect(await screen.findByText(/“Broken” can’t be used yet/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy()
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Lead generation' }).checked).toBe(true)
  expect((await api.projects.get(ID)).templateVersion?.templateId).toBe('tpl_leadgen')
})

it('drops an unedited response with its form', async () => {
  renderApp(<Step step="brief" />)
  await chooseForm('form_event')
  await vi.waitFor(async () => expect(await brief()).toMatchObject({ formId: 'form_event', submissionId: null, answers: [] }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await vi.waitFor(() => expect(screen.getByRole<HTMLInputElement>('radio', { name: /No response/ }).checked).toBe(true))
})

it('asks before another form or response replaces edited answers', async () => {
  await editAnswer()
  renderApp(<Step step="brief" />)
  await chooseForm('form_event')
  await screen.findByText('Replace your edited answers?')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect((await brief()).answers[0]?.value).toBe('Edited')
  await settle(() => void fireEvent.click(screen.getByRole('radio', { name: /Brightwell/ })))
  await screen.findByText(/You changed the copy of Wren/)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await chooseForm('form_event')
  fireEvent.click(await screen.findByRole('button', { name: 'Replace' }))
  await vi.waitFor(async () => expect(await brief()).toMatchObject({ formId: 'form_event', submissionId: null, answers: [] }))
})

it('says that the description is too long instead of cutting it', async () => {
  renderApp(<Step step="brief" />)
  fireEvent.change(await screen.findByLabelText('What should the page do?'), { target: { value: 'x'.repeat(20_001) } })
  expect(screen.getByText('Use at most 20,000 characters. This has 20,001.')).toBeTruthy()
})
