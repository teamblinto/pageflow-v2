import { ApiError, type ProjectDetail } from '@pageflow/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { keys, useProject } from '@/api/queries'
import { reconnected } from '@/lib/reconnect'
import { ToastProvider } from '@/ui/Toast'
import { ContentPanel, SaveState } from './ContentPanel'
import { useContentDraft, type ContentDraft } from './useContentDraft'

const ID = 'prj_harbour'
let client: QueryClient
let draft: ContentDraft
const updateContent = vi.spyOn(api.projects, 'updateContent')
const upload = vi.spyOn(api.media, 'upload')

function Panel() {
  const project = useProject(ID).data as ProjectDetail
  const now = useContentDraft(project, false)
  // eslint-disable-next-line react-hooks/globals -- the test calls it like the builder does
  draft = now
  const manifest = project.templateVersion?.manifest
  return (
    <>
      {manifest && now.content && <ContentPanel manifest={manifest} content={now.content} draft={now} paused={null} open={new Set()} onOpen={() => undefined} target={null} onReveal={() => undefined} />}
      <SaveState draft={now} />
    </>
  )
}
const links = () => screen.getAllByPlaceholderText<HTMLInputElement>('https://, email or phone')

beforeEach(async () => {
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  await api.auth.signIn({ email: 'maya@fieldnote.example', password: 'pageflow' })
  client.setQueryData(keys.project(ID), await api.projects.get(ID))
  Object.assign(HTMLElement.prototype, { showPopover: () => undefined })
  render(<QueryClientProvider client={client}><ToastProvider><Panel /></ToastProvider></QueryClientProvider>)
})
afterEach(() => {
  cleanup()
  client.clear()
  updateContent.mockReset()
  upload.mockReset()
})

it('saves by itself when the server is back', async () => {
  updateContent.mockRejectedValueOnce(new ApiError('network', 'Couldn’t reach the server.'))
  await act(async () => {
    draft.change({ slots: { 'hero.title': 'Typed offline' } })
    expect(await draft.flush()).toBe(false)
  })
  expect(draft.status).toBe('failed')
  act(reconnected)
  await waitFor(() => expect(draft.status).toBe('saved'))
  expect((await api.projects.get(ID)).content?.slots['hero.title']).toBe('Typed offline')
  act(reconnected)
  expect(updateContent).toHaveBeenCalledTimes(2)
})

it('never says that a wrong link is saved', async () => {
  const link = links()[0]!
  fireEvent.change(link, { target: { value: 'javascript:alert(1)' } })
  expect(draft.status).toBe('unsaved')
  fireEvent.blur(link)
  expect(screen.getByText('Enter a web address, an email or a phone number.')).toBeTruthy()
  expect(screen.getByText('Fix the marked field to save it')).toBeTruthy()
  expect(await draft.flush()).toBe(false)
  fireEvent.change(link, { target: { value: 'example.com' } })
  fireEvent.blur(link)
  await act(async () => expect(await draft.flush()).toBe(true))
  expect(screen.getByText('All changes saved')).toBeTruthy()
  expect(links()[0]!.value).toBe('https://example.com')
})

it('names the limit for a large picture without sending it', () => {
  const picker = document.querySelector<HTMLInputElement>('input[type="file"]')!
  const file = Object.defineProperty(new File(['x'], 'a.png', { type: 'image/png' }), 'size', { value: 6 * 1024 * 1024 })
  fireEvent.change(picker, { target: { files: [file] } })
  expect(screen.getByText('Images can be up to 5 MB.')).toBeTruthy()
  expect(upload).not.toHaveBeenCalled()
})
