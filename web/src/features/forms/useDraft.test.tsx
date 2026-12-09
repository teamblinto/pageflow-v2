import { ApiError } from '@pageflow/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { reconnected } from '@/lib/reconnect'
import { signIn } from '@/test/ui'
import { useDraft } from './useDraft'

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => () => undefined, createLink: () => () => null }))

const client = new QueryClient()
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
const saveDraft = vi.spyOn(api.forms, 'saveDraft')
const start = async () => {
  const form = await api.forms.create()
  return { id: form.id, ...renderHook(() => useDraft(form), { wrapper }) }
}
const title = async (id: string) => (await api.forms.get(id)).draft.title
const offline = () => saveDraft.mockRejectedValue(new ApiError('network', 'Offline'))

beforeEach(signIn)
afterEach(() => {
  cleanup()
  saveDraft.mockReset()
})

it.each(['open', 'left'])('saves a form that is %s as soon as the server is back', async (state) => {
  const { id, result, unmount } = await start()
  offline()
  await act(async () => {
    result.current.store.edit((d) => ({ ...d, title: 'Typed offline' }))
    await result.current.store.flush()
  })
  expect(result.current.status).toBe('failed')
  if (state === 'left') {
    unmount()
    await vi.waitFor(() => expect(saveDraft).toHaveBeenCalledTimes(2))
    await Promise.resolve()
  }
  saveDraft.mockReset()
  act(reconnected)
  await vi.waitFor(async () => expect(await title(id)).toBe('Typed offline'))
})

it('doesn’t send what the server can’t store, and says which text it is', async () => {
  const { result } = await start()
  await act(async () => {
    result.current.store.edit((d) => ({ ...d, thanksMessage: 'x'.repeat(2001) }))
    await result.current.store.flush()
  })
  expect(saveDraft).not.toHaveBeenCalled()
  expect(result.current.error).toContain('The thank-you message is too long.')
  await act(async () => {
    result.current.store.edit((d) => ({ ...d, thanksMessage: 'Thanks' }))
    await result.current.store.flush()
  })
  expect(result.current.status).toBe('saved')
})
