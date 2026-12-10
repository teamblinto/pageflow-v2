import { ApiError, type PreviewSource } from '@pageflow/shared'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { reconnected } from '@/lib/reconnect'
import { PagePreview } from './PagePreview'
import { takeTurn } from './previewLinks'

let project = 0
let links = 0
const create = vi.spyOn(api.previews, 'create')
const page = (rev: number): PreviewSource => ({ kind: 'project', projectId: `prj_${project}`, rev })
const ui = (rev: number) => <PagePreview source={page(rev)} title="Page" />
const frames = () => [...document.querySelectorAll('iframe')]
const shown = () => document.querySelector<HTMLIFrameElement>('iframe[data-shown="true"]')?.getAttribute('src')
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const dispatch = async (event: Event) => {
  act(() => void window.dispatchEvent(event))
  await settle()
}
const say = (data: object, source: MessageEventSource | null) => dispatch(new MessageEvent('message', { data: { source: 'pageflow-preview', ...data }, source, origin: 'null' }))
const ready = (index: number) => say({ type: 'ready' }, frames()[index]?.contentWindow ?? null)

beforeEach(() => {
  vi.useFakeTimers()
  project++
  links = 0
  create.mockReset().mockImplementation(() => Promise.resolve({ url: `about:blank#${++links}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('keeps the old page until the new one is ready, and its scroll position', async () => {
  const view = render(ui(1))
  await settle()
  expect(frames()[0]?.getAttribute('sandbox')).toBe('allow-scripts')
  expect(shown()).toBeUndefined()
  await ready(0)
  expect(shown()).toBe('about:blank#1')
  await say({ type: 'scroll', y: 420 }, frames()[0]?.contentWindow ?? null)

  view.rerender(ui(2))
  await settle()
  expect(frames()).toHaveLength(2)
  expect(shown()).toBe('about:blank#1')
  const told = vi.spyOn(frames()[1]!.contentWindow!, 'postMessage')
  await ready(1)
  expect(told).toHaveBeenCalledWith({ type: 'pf:scroll', y: 420 }, '*')
  expect(frames()).toHaveLength(1)
  expect(shown()).toBe('about:blank#2')
})

it('ignores other windows that claim to be the page', async () => {
  render(ui(1))
  await settle()
  await say({ type: 'ready' }, window)
  expect(shown()).toBeUndefined()
})

it('gets a new link when the first one doesn’t show the page, then offers to try again', async () => {
  render(ui(1))
  await settle()
  for (const link of [1, 2]) {
    expect(frames().map((f) => f.getAttribute('src'))).toEqual([`about:blank#${link}`])
    // The browser also says “load” for an error page, but no message follows.
    fireEvent.load(frames()[0]!)
    await settle(1500)
  }
  expect(frames()).toHaveLength(0)
  expect(screen.getByRole('alert').textContent).toContain('The preview didn’t load')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await settle()
  await ready(0)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(shown()).toBeDefined()
})

it('keeps the last page on screen when a new one can’t be made', async () => {
  const view = render(ui(1))
  await settle()
  await ready(0)
  create.mockRejectedValueOnce(new ApiError('network', 'You’re offline.'))
  view.rerender(ui(2))
  await settle()
  expect(shown()).toBe('about:blank#1')
  expect(screen.getByRole('alert').textContent).toContain('You’re offline.')
  await dispatch(new Event('online'))
  await ready(1)
  expect(shown()).toBe('about:blank#2')
})

it('loads by itself when the server is back', async () => {
  create.mockRejectedValueOnce(new ApiError('network', 'Couldn’t reach the server.'))
  render(ui(1))
  await settle()
  expect(screen.getByRole('alert').textContent).toContain('Couldn’t reach the server.')
  act(reconnected)
  await settle()
  await ready(0)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(shown()).toBe('about:blank#1')
})

it('uses a link again until shortly before it expires', async () => {
  for (const wait of [0, 500_000, 60_000]) {
    await settle(wait)
    const view = render(ui(1))
    await settle()
    view.unmount()
  }
  expect(create).toHaveBeenCalledTimes(2)
})

it('lets three thumbnails load at a time', async () => {
  const done = await Promise.all([takeTurn(), takeTurn(), takeTurn()])
  const order: number[] = []
  const waiting = [4, 5].map(async (n) => {
    const end = await takeTurn()
    order.push(n)
    return end
  })
  await settle()
  expect(order).toEqual([])
  done[0]?.()
  await settle()
  expect(order).toEqual([4])
  done[1]?.()
  done[2]?.()
  for (const end of await Promise.all(waiting)) end()
  expect(order).toEqual([4, 5])
})
