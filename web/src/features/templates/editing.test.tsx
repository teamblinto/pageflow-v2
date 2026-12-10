import { ApiError, type TemplateFiles } from '@pageflow/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, renderHook, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { reconnected } from '@/lib/reconnect'
import { renderApp, settle, signIn } from '@/test/ui'
import { NewTemplateDialog } from './NewTemplateDialog'
import TemplateEditorPage from './TemplateEditorPage'
import TemplatePage from './TemplatePage'
import { useDraftSave } from './useDraftSave'

const navigate = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', () => ({ useBlocker: () => undefined, useNavigate: () => navigate, createLink: () => () => null, Link: () => null }))
// The code editor and the page need a real browser.
vi.mock('./CodeEditor', () => ({
  CodeEditor: ({ label, initial, onChange }: { label: string; initial: string; onChange: (text: string) => void }) => <textarea aria-label={label} defaultValue={initial} onChange={(e) => onChange(e.target.value)} />,
}))
vi.mock('./SizedPreview', () => ({ SizedPreview: () => null, SizeSwitch: () => null }))

const ID = 'prj_harbour'
const script = () => screen.findByLabelText<HTMLTextAreaElement>('JS code')
const projectScript = async () => (await api.projects.get(ID)).templateVersion?.files['script.js']
const saveAs = async (text: string) => {
  const { id, files } = (await api.projects.get(ID)).templateVersion!
  return api.templates.createProjectVersion({ projectId: ID, baseVersionId: id, files: { ...files, 'script.js': text } })
}
const press = (name: string) => settle(() => void fireEvent.click(screen.getByRole('button', { name })))
/** Two people have the same template open, and the other one saves first. */
async function meet() {
  renderApp(<TemplateEditorPage templateId="any" projectId={ID} />)
  fireEvent.change(await script(), { target: { value: '// mine' } })
  await saveAs('// theirs')
  await press('Save for this project')
  await screen.findByText(/Someone else changed the template/)
}

beforeEach(signIn)
afterEach(() => {
  cleanup()
  navigate.mockReset()
  vi.restoreAllMocks()
})

it('keeps both versions of a project’s template until someone chooses', async () => {
  await meet()
  expect([(await script()).value, await projectScript()]).toEqual(['// mine', '// theirs'])
  expect(navigate).not.toHaveBeenCalled()
  await press('Load the latest')
  expect((await script()).value).toBe('// theirs')
  expect(screen.queryByText(/Someone else changed/)).toBeNull()
})

it('can save over the other version', async () => {
  await meet()
  await press('Keep mine')
  await vi.waitFor(() => expect(navigate).toHaveBeenCalled())
  expect(await projectScript()).toBe('// mine')
})

it('doesn’t take its own save for somebody else’s when the answer got lost', async () => {
  renderApp(<TemplateEditorPage templateId="any" projectId={ID} />)
  fireEvent.change(await script(), { target: { value: '// mine' } })
  const arrive = api.templates.createProjectVersion
  vi.spyOn(api.templates, 'createProjectVersion').mockImplementationOnce(async (input) => {
    await arrive(input)
    throw new ApiError('network', 'Offline')
  })
  await press('Save for this project')
  await screen.findByText('Offline')
  await press('Save for this project')
  await vi.waitFor(() => expect(navigate).toHaveBeenCalled())
})

it('saves a template draft as soon as the server is back', async () => {
  const template = await api.templates.get('tpl_leadgen')
  const files: TemplateFiles = template.latest!.files
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const { result, rerender } = renderHook((now: TemplateFiles) => useDraftSave(template, now), { wrapper, initialProps: files })
  const save = vi.spyOn(api.templates, 'saveDraft').mockRejectedValueOnce(new ApiError('network', 'Offline'))
  rerender({ ...files, 'script.js': '// offline' })
  await act(async () => void (await result.current.flush()))
  expect([result.current.status, save.mock.calls.length]).toEqual(['failed', 1])
  act(reconnected)
  await vi.waitFor(() => expect(result.current.status).toBe('saved'))
  expect((await api.templates.get('tpl_leadgen')).draft?.files['script.js']).toBe('// offline')
})

it('takes back “Enter a name.” once there is one', async () => {
  renderApp(<NewTemplateDialog onClose={() => undefined} />)
  await settle(() => void fireEvent.submit(document.querySelector('form')!))
  await screen.findByText('Enter a name.')
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Studio' } })
  expect(screen.queryByText('Enter a name.')).toBeNull()
})

it('loads what can be edited in an older version, and keeps the list in place meanwhile', async () => {
  const { id, latest, draftRev } = await api.templates.get('tpl_leadgen')
  const html = latest!.files['index.html']
  await api.templates.saveDraft({ templateId: id, rev: draftRev, files: { ...latest!.files, 'index.html': html.replace('</body>', '<p data-pf-text="extra" data-pf-label="Only in the new one">x</p></body>') } })
  await api.templates.publishVersion(id, '')
  let answer = () => undefined as void
  const load = api.templates.version
  vi.spyOn(api.templates, 'version').mockImplementationOnce(async (versionId) => {
    await new Promise<void>((resolve) => (answer = resolve))
    return load(versionId)
  })
  renderApp(<TemplatePage templateId={id} />)
  const list = await screen.findByRole('region', { name: 'Editable content' })
  const extra = () => within(list).queryByText('Only in the new one')
  expect(extra()).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Version ${latest!.number}`) }))
  expect(list.querySelector('[aria-busy="true"]')).toBeTruthy()
  expect(extra()).toBeTruthy()
  await settle(() => answer())
  await vi.waitFor(() => expect(extra()).toBeNull())
  expect(list.querySelector('[aria-busy="true"]')).toBeNull()
})
