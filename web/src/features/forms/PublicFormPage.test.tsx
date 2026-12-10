import { ApiError, type FormField } from '@pageflow/shared'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { renderApp, settle, signIn } from '@/test/ui'
import PublicFormPage from './PublicFormPage'

const field = (id: string, type: FormField['type'], label: string): FormField => ({ id, type, label, help: '', required: false })
const arrive = api.publicForms.submit
const submit = vi.spyOn(api.publicForms, 'submit')
const upload = vi.spyOn(api.publicForms, 'upload')
let form: { id: string; publicId: string }

beforeEach(async () => {
  sessionStorage.clear()
  await signIn()
  const { id, publicId, rev, draft } = await api.forms.create({ title: 'Brief' })
  await api.forms.saveDraft({ formId: id, rev, draft: { ...draft, fields: [field('name', 'short_text', 'Name'), field('more', 'long_text', 'More'), field('logo', 'file', 'Logo')] } })
  await api.forms.publish(id)
  form = { id, publicId }
})
afterEach(() => {
  cleanup()
  submit.mockReset()
  upload.mockReset()
})

const open = async () => {
  const view = renderApp(<PublicFormPage publicId={form.publicId} />)
  await screen.findByLabelText(/Name/)
  return view
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const send = () => settle(() => void fireEvent.click(screen.getByRole('button', { name: 'Send' })))
const choose = (...files: File[]) => settle(() => void fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } }))
const done = () => screen.findByRole('heading', { name: 'All done' })
const stored = async () => Promise.all((await api.forms.submissions(form.id)).map(async (s) => (await api.forms.submission(s.id)).answers['name']))
/** The response arrives, but the visitor never hears so. */
const loseAnswer = () =>
  submit.mockImplementationOnce(async (input) => {
    await arrive(input)
    throw new ApiError('network', 'Couldn’t reach the server.')
  })

it('stores a response once when its first answer got lost, also after a reload', async () => {
  const view = await open()
  type(/Name/, 'Wren')
  loseAnswer()
  await send()
  await screen.findByText(/Couldn’t reach the server/)
  view.unmount()
  await open()
  await send()
  await done()
  expect(await stored()).toEqual(['Wren'])
})

it('doesn’t lose a correction made after the first answer got lost', async () => {
  await open()
  type(/Name/, 'Wern')
  loseAnswer()
  await send()
  await screen.findByText(/Couldn’t reach the server/)
  type(/Name/, 'Wren')
  await send()
  await done()
  expect((await stored()).sort()).toEqual(['Wern', 'Wren'])
})

it('takes a second response from the same browser', async () => {
  for (const name of ['One', 'Two']) {
    const view = await open()
    type(/Name/, name)
    await send()
    await done()
    view.unmount()
  }
  expect((await stored()).sort()).toEqual(['One', 'Two'])
})

it('doesn’t send without a file that was refused until it is removed', async () => {
  await open()
  await choose(new File(['x'], 'roof.heic', { type: 'image/heic' }))
  await send()
  expect(screen.getByText('roof.heic wasn’t added. Remove it or choose another file.')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Logo' })).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Remove roof.heic' }))
  expect(screen.queryByText(/wasn’t added/)).toBeNull()
  await send()
  await done()
})

it('waits for an upload, and no longer once it is cancelled', async () => {
  await open()
  upload.mockReturnValueOnce(new Promise(() => undefined))
  await choose(new File(['x'], 'roof.png', { type: 'image/png' }))
  await send()
  expect(screen.getByText(/A file is still uploading/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel roof.png' }))
  await send()
  await done()
  expect(submit).toHaveBeenCalledTimes(1)
})

it('keeps a text that is too long and says so at the question', async () => {
  await open()
  type(/More/, 'x'.repeat(20_001))
  expect(screen.getByText('Use at most 20,000 characters. This has 20,001.')).toBeTruthy()
  await send()
  expect(submit).not.toHaveBeenCalled()
  type(/More/, 'x')
  submit.mockRejectedValueOnce(new ApiError('invalid', 'Some text is too long.', { 'answers.name': 'Use at most 5 characters.' }))
  await send()
  await waitFor(() => expect(screen.getByLabelText(/Name/).getAttribute('aria-invalid')).toBe('true'))
  expect(screen.getByText('Use at most 5 characters.')).toBeTruthy()
})
