import { ApiError, type ProjectDetail } from '@pageflow/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { keys, useProject } from '@/api/queries'
import { reconnected } from '@/lib/reconnect'
import { useSetupDraft } from './useSetupDraft'

vi.mock('@tanstack/react-router', () => ({ useBlocker: () => undefined }))

const ID = 'prj_wren'
let client: QueryClient
const updateDraft = vi.spyOn(api.projects, 'updateDraft')
const server = () => api.projects.get(ID)

async function start() {
  const project = await server()
  client.setQueryData(keys.project(ID), project)
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useSetupDraft(useProject(ID).data as ProjectDetail), { wrapper }).result
}

beforeEach(async () => {
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  await api.auth.signIn({ email: 'maya@fieldnote.example', password: 'pageflow' })
})
afterEach(() => {
  cleanup()
  client.clear()
  updateDraft.mockReset()
})

it('puts unsaved answers on top of what somebody else saved first', async () => {
  const draft = await start()
  const before = await server()
  const edit = (index: number, value: string) => before.brief.answers.map((a, i) => (i === index ? { ...a, value } : a))
  await api.projects.updateDraft({ projectId: ID, rev: before.draftRev, patch: { prompt: 'Theirs', answers: edit(1, 'Theirs') } })
  await act(async () => expect(await draft.current.save({ answers: edit(0, 'Mine') })).toBe(true))
  const { brief } = await server()
  expect([brief.prompt, brief.answers[0]?.value, brief.answers[1]?.value]).toEqual(['Theirs', 'Mine', 'Theirs'])
  expect(draft.current.prompt).toBe('Theirs')
  expect(draft.current.status).toBe('saved')
})

it('keeps what was typed when saving fails, and saves it the next time', async () => {
  const draft = await start()
  updateDraft.mockRejectedValueOnce(new ApiError('network', 'Offline'))
  await act(async () => expect(await draft.current.save({ prompt: 'Typed offline' })).toBe(false))
  expect([draft.current.prompt, draft.current.status]).toEqual(['Typed offline', 'failed'])
  await act(async () => expect(await draft.current.save()).toBe(true))
  expect((await server()).brief.prompt).toBe('Typed offline')
})

it('saves what was typed as soon as the server is back', async () => {
  const draft = await start()
  updateDraft.mockRejectedValueOnce(new ApiError('network', 'Offline'))
  await act(async () => void (await draft.current.save({ prompt: 'Typed offline' })))
  act(reconnected)
  await vi.waitFor(() => expect(draft.current.status).toBe('saved'))
  expect((await server()).brief.prompt).toBe('Typed offline')
})

it('saves one at a time and ends with the last text', async () => {
  const draft = await start()
  await act(async () => void (await Promise.all(['a', 'ab', 'abc'].map((prompt) => draft.current.save({ prompt })))))
  expect((await server()).brief.prompt).toBe('abc')
  const revs = updateDraft.mock.calls.map(([input]) => input.rev)
  expect(revs).toEqual([...new Set(revs)].sort((a, b) => a - b))
  expect(draft.current.prompt).toBe('abc')
})
