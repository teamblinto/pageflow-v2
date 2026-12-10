import { ApiError } from '@pageflow/shared'
import { act, cleanup, render, screen as page } from '@testing-library/react'
import { Component, Suspense, type ComponentType, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { reconnected } from '@/lib/reconnect'
import { Broken, screen } from './screen'

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null }
  static getDerivedStateFromError = (error: Error) => ({ error })
  reset = () => this.setState({ error: null })
  override render() {
    return this.state.error ? <Broken error={this.state.error} reset={this.reset} /> : this.props.children
  }
}
type Module = { default: ComponentType<{ name: string }> }
const module: Module = { default: ({ name }) => <h1>Hello {name}</h1> }
const failed = () => Promise.reject<Module>(new TypeError('Failed to fetch dynamically imported module'))
const methods = vi.spyOn(api.auth, 'methods')
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

const show = (ui: ReactNode) =>
  act(async () => {
    render(ui)
    await vi.advanceTimersByTimeAsync(0)
  })
async function open(load: () => Promise<Module>) {
  const Screen = screen(load)
  await show(<Boundary><Suspense fallback="Loading"><Screen name="Maya" /></Suspense></Boundary>)
  await settle(1)
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  methods.mockReset().mockResolvedValue({ password: true, google: false } as never)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
const unreachable = () => methods.mockRejectedValue(new ApiError('network', 'Couldn’t reach the server.'))

it('says that the server can’t be reached, and opens when it is back', async () => {
  unreachable()
  const load = vi.fn(failed)
  await open(load)
  expect(page.getByRole('alert').textContent).toContain('Couldn’t reach the server')
  methods.mockResolvedValue({} as never)
  load.mockResolvedValue(module)
  act(reconnected)
  await settle()
  expect(page.getByRole('heading').textContent).toBe('Hello Maya')
})

it('also tries by itself, for visitors without a live connection', async () => {
  unreachable()
  const load = vi.fn(failed)
  await open(load)
  await settle(5000)
  expect(page.getByRole('alert').textContent).toContain('Couldn’t reach the server')
  methods.mockResolvedValue({} as never)
  load.mockResolvedValue(module)
  await settle(5000)
  expect(page.getByRole('heading').textContent).toBe('Hello Maya')
})

it('asks for a reload when the server answers but no longer has the file', async () => {
  await open(failed)
  expect(page.getByText('Reload to open this screen')).toBeTruthy()
  expect(page.getByRole('button', { name: 'Reload' })).toBeTruthy()
})

it('starts over after a failed preload', async () => {
  const load = vi.fn(() => Promise.resolve(module)).mockImplementationOnce(failed)
  const Screen = screen(load)
  await Screen.preload()
  await show(<Suspense><Screen name="Theo" /></Suspense>)
  expect(page.getByRole('heading').textContent).toBe('Hello Theo')
})
