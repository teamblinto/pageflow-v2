import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { useProject } from '@/api/queries'
import { renderApp, settle, signIn } from '@/test/ui'
import { BriefStep } from './BriefStep'
import { ReviewStep } from './ReviewStep'
import { useSetupDraft } from './useSetupDraft'

vi.mock('@tanstack/react-router', () => ({ useBlocker: () => undefined, createLink: () => () => null, Link: () => null }))

const ID = 'prj_wren'
function Step({ step }: { step: 'brief' | 'review' }) {
  const project = useProject(ID).data
  return project ? <Open {...{ project, step }} /> : null
}
function Open({ project, step }: { project: NonNullable<ReturnType<typeof useProject>['data']>; step: 'brief' | 'review' }) {
  const draft = useSetupDraft(project)
  return (
    <>
      <p>{draft.status}</p>
      {step === 'brief' ? <BriefStep draft={draft} error={null} /> : <ReviewStep project={project} draft={draft} error={null} onChangeTemplate={() => undefined} />}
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
