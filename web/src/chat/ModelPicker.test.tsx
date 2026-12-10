import { ApiError, type AiConnection, type ModelOption } from '@pageflow/shared'
import { QueryClient } from '@tanstack/react-query'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { useEffect, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { keys } from '@/api/queries'
import { renderApp, settle } from '@/test/ui'
import { ModelPicker } from './ModelPicker'
import { useModelChoice, type Choice } from './useModelChoice'

vi.mock('@tanstack/react-router', () => ({ createLink: () => ({ children }: { children: ReactNode }) => <a href="/settings/ai">{children}</a> }))
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })

const model = (provider: string, id: string, patch: Partial<ModelOption> = {}): ModelOption => ({ id, provider, label: id, description: '', available: true, isDefault: false, efforts: [], defaultEffort: null, fastMode: false, more: false, ...patch })
const connection = (provider: string, name: string, status: AiConnection['status'] = 'connected'): AiConnection => ({ provider, name, status, account: null, plan: null, connectedAt: null, resetsAt: null })
const MODELS = [
  model('acme', 'Acme One', { isDefault: true, efforts: ['low', 'high', 'very_deep'], defaultEffort: 'high', fastMode: true }),
  model('acme', 'Acme Two'),
  model('acme', 'Acme Old', { more: true }),
  model('zed', 'Zed', { description: 'Small and quick' }),
]
let choice: Choice
let client: QueryClient
const refresh = vi.spyOn(api.ai, 'models')
// A popover doesn't open again right after it closed.
let time = 0
vi.spyOn(performance, 'now').mockImplementation(() => (time += 1000))
function Host() {
  const current = useModelChoice(null)
  useEffect(() => void (choice = current))
  return <ModelPicker choice={current} />
}
async function open(zed: AiConnection['status'] = 'connected', role = 'owner', models: ModelOption[] | null = MODELS) {
  client.setQueryData(keys.me, { id: 'u', role })
  client.setQueryData(keys.members, [{ id: 'o', name: 'Maya Owner', role: 'owner' }])
  client.setQueryData(keys.limits, [])
  client.setQueryData(keys.connections, [connection('acme', 'Acme'), connection('zed', 'Zed', zed)])
  if (models) client.setQueryData(keys.models, models)
  renderApp(<Host />, client)
  await settle(() => fireEvent.click(trigger()))
}
const trigger = () => screen.getByRole('button', { name: /^Model:/ })
const search = () => screen.getByRole('combobox', { name: 'Search models' })
const options = () => screen.queryAllByRole('option').map((o) => o.firstElementChild?.firstChild?.textContent)
const active = () => document.getElementById(search().getAttribute('aria-activedescendant') ?? '')?.firstElementChild?.firstChild?.textContent
const press = (key: string) => fireEvent.keyDown(search(), { key })

beforeEach(() => {
  localStorage.clear()
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  refresh.mockReset().mockResolvedValue(MODELS)
})
afterEach(cleanup)

it('is used from the keyboard and closes when there is nothing more to set', async () => {
  await open()
  expect(document.activeElement).toBe(search())
  expect(options()).toEqual(['Acme One', 'Acme Two', 'Zed'])
  expect(active()).toBe('Acme One')
  press('ArrowUp')
  expect(active()).toBe('Zed')
  press('ArrowDown')
  expect(active()).toBe('Acme One')
  press('End')
  press('Home')
  press('ArrowDown')
  expect(active()).toBe('Acme Two')
  // False: the composer's form must not get this Enter.
  expect(press('Enter')).toBe(false)
  expect(choice.model?.id).toBe('Acme Two')
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(document.activeElement).toBe(trigger())
  expect(trigger().textContent).toBe('Model: Two')
  await settle(() => fireEvent.click(trigger()))
  press('Escape')
  expect(screen.queryByRole('combobox')).toBeNull()
  cleanup()
  renderApp(<Host />, client)
  expect(choice.model?.id).toBe('Acme Two')
})

it('finds models by any text, also the rarely used ones', async () => {
  await open()
  fireEvent.change(search(), { target: { value: 'old' } })
  expect([options(), active()]).toEqual([['Acme Old'], 'Acme Old'])
  fireEvent.change(search(), { target: { value: 'quick' } })
  expect(options()).toEqual(['Zed'])
  fireEvent.change(search(), { target: { value: 'nothing' } })
  expect(screen.getByText('No models match.')).toBeTruthy()
  press('Enter')
  press('ArrowDown')
  fireEvent.change(search(), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'More models (1)' }))
  expect(options()).toEqual(['Acme One', 'Acme Two', 'Acme Old', 'Zed'])
})

it('sets reasoning and fast mode only for a model that has them', async () => {
  await open()
  expect(screen.getAllByRole('radio').map((r) => r.parentElement?.textContent)).toEqual(['Low', 'High', 'Very deep'])
  fireEvent.click(screen.getByRole('radio', { name: 'Very deep' }))
  fireEvent.click(screen.getByRole('switch', { name: 'Fast mode' }))
  expect(trigger().textContent).toBe('Model: Fast mode, OneVery deep')
  expect(await choice.resolve()).toEqual({ modelId: 'Acme One', effort: 'very_deep', fast: true })
  fireEvent.click(screen.getByRole('option', { name: /Zed/ }))
  expect(await choice.resolve()).toEqual({ modelId: 'Zed' })
  await settle(() => fireEvent.click(trigger()))
  expect(screen.queryByRole('radio')).toBeNull()
  expect(screen.queryByRole('switch')).toBeNull()
})

it('asks for new models when it opens and keeps the list until they arrive', async () => {
  let answer: (m: ModelOption[]) => void = () => undefined
  refresh.mockReturnValue(new Promise((resolve) => (answer = resolve)))
  await open()
  expect(refresh).toHaveBeenCalledWith(true)
  expect(options()).toHaveLength(3)
  await settle(() => answer([...MODELS, model('zed', 'Zed New')]))
  await vi.waitFor(() => expect(options()).toContain('Zed New'))
})

it('keeps the list when asking fails, and says so', async () => {
  refresh.mockRejectedValue(new ApiError('network', 'Offline'))
  await open()
  await screen.findByText('Couldn’t check for new models.')
  expect(options()).toHaveLength(3)
})

it('offers a retry when there is no list at all', async () => {
  refresh.mockRejectedValue(new ApiError('network', 'Offline'))
  await open('connected', 'owner', null)
  await screen.findByText('The models didn’t load.')
  refresh.mockResolvedValue(MODELS)
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await vi.waitFor(() => expect(options()).toHaveLength(3))
})

it('explains a provider that can’t be used', async () => {
  await open('disconnected')
  expect(options()).toEqual(['Acme One', 'Acme Two'])
  expect(screen.getByRole('link', { name: 'Connect Zed' })).toBeTruthy()
  cleanup()
  await open('expired', 'member')
  expect(screen.getByText('The Zed sign-in has expired. Ask Maya Owner to reconnect it.')).toBeTruthy()
  expect(screen.queryByRole('link')).toBeNull()
  cleanup()
  await open('limited')
  expect(screen.getByText('The Zed plan limit is reached. Zed didn’t report when it resets.')).toBeTruthy()
})
