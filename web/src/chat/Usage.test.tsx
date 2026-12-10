import { ApiError, type AiConnection, type AiLimits, type Run, type RunUsage, type ThreadDetail } from '@pageflow/shared'
import { QueryClient } from '@tanstack/react-query'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { keys } from '@/api/queries'
import { renderApp, settle } from '@/test/ui'
import { Usage } from './Usage'

vi.mock('@tanstack/react-router', () => ({ createLink: () => ({ children }: { children: ReactNode }) => <a href="/settings/ai">{children}</a> }))
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })

const NOW = Date.parse('2026-03-01T12:00:00Z')
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString()
const reply: RunUsage = { inputTokens: 40_000, cachedTokens: 32_000, outputTokens: 1540, context: { used: 42_000, max: 200_000 } }
const thread = (usage: RunUsage | null, unreported = 0): ThreadDetail => ({
  id: 't', kind: 'chat', title: 'T', updatedAt: '', projectId: null, messages: [], activeRun: null,
  lastRun: { id: 'r', status: 'done', usage } as Run,
  usage: { inputTokens: 90_000, cachedTokens: 60_000, outputTokens: 3000, reported: usage ? 2 : 0, unreported },
})
const limits = (patch: Partial<AiLimits> = {}): AiLimits => ({ provider: 'acme', checkedAt: at(-3), problem: null, windows: [{ id: 'a', label: '5 hours', usedPercent: 54, resetsAt: at(125), planWide: true }, { id: 'b', label: 'Week', usedPercent: 85, resetsAt: null, planWide: true }], ...patch })
async function show(of: ThreadDetail | undefined, reported: AiLimits[], status: AiConnection['status'] = 'connected') {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  client.setQueryData(keys.me, { id: 'u', role: 'owner' })
  client.setQueryData(keys.members, [])
  client.setQueryData(keys.connections, [{ provider: 'acme', name: 'Acme', status, account: null, plan: null, connectedAt: null, resetsAt: null }])
  client.setQueryData(keys.limits, reported)
  renderApp(<Usage thread={of} provider="acme" />, client)
  await settle(() => fireEvent.click(trigger()))
  return screen.getByRole('dialog').textContent
}
const trigger = () => screen.getByRole('button', { name: /^Usage/ })

beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('shows what the conversation and the latest reply used', async () => {
  const text = await show(thread(reply, 1), [limits()])
  expect(text).toContain('42k / 200k')
  expect(screen.getByRole('meter', { name: 'Context' }).getAttribute('aria-valuenow')).toBe('21')
  expect(screen.getAllByRole('row').slice(1).map((r) => [...r.children].map((c) => c.textContent))).toEqual([['Latest reply', '40k', '32k', '1.5k'], ['All replies', '90k', '60k', '3k']])
  expect(text).toContain('1 reply didn’t report usage and isn’t included.')
  expect(text).toContain('Nothing is estimated.')
})

it('doesn’t make up what wasn’t reported', async () => {
  expect(await show(thread({ ...reply, context: { used: 42_000, max: null } }), [])).toContain('42k, size not reported')
  expect(screen.queryByRole('meter')).toBeNull()
  cleanup()
  expect(await show(thread(null, 2), [])).toContain('The replies so far didn’t report any usage.')
  cleanup()
  expect(await show(undefined, [])).toContain('Usage shows here after the next reply.')
})

it('counts down to the reset and stops trusting a number from before it', async () => {
  const text = await show(undefined, [limits()])
  expect(text).toContain('46% left')
  expect(text).toContain('Resets in 2h 5m')
  expect(text).toContain('Getting low15% left')
  expect(text).toContain('Reset time not reported')
  expect(text).toContain('Reported by Acme, 3 minutes ago')
  act(() => void vi.advanceTimersByTime(5 * 60_000))
  expect(screen.getByText('Resets in 2h')).toBeTruthy()
  act(() => void vi.advanceTimersByTime(120 * 60_000))
  expect(screen.getByText('Has reset. Check again to see what’s left.')).toBeTruthy()
})

it('doesn’t show a missing number as none', async () => {
  const old = thread({ ...reply, cachedTokens: null })
  expect(await show({ ...old, usage: { ...old.usage, cachedTokens: null } }, [limits()])).toContain('All replies90k–Not reported3k')
})

it('warns on the button shortly before the limit', async () => {
  await show(undefined, [limits({ windows: [{ id: 'a', label: '5 hours', usedPercent: 89, resetsAt: at(10), planWide: true }] })])
  expect(trigger().textContent).toBe('Usage')
  cleanup()
  await show(undefined, [limits({ windows: [{ id: 'a', label: '5 hours', usedPercent: 92, resetsAt: at(10), planWide: true }] })])
  expect(trigger().textContent).toBe('Usage: 8% of plan left')
  cleanup()
  // Another model's allowance leaves the plan open.
  await show(undefined, [limits({ windows: [{ id: 'a', label: 'Week · Big', usedPercent: 100, resetsAt: null, planWide: false }] })])
  expect(trigger().textContent).toBe('Usage')
})

it('says why there are no limits or no new ones', async () => {
  expect(await show(undefined, [limits({ windows: [] })])).toContain('Acme hasn’t reported any plan limits.')
  cleanup()
  expect(await show(undefined, [limits({ windows: [], problem: 'unsupported' })])).toContain('Acme doesn’t report plan limits for this account.')
  cleanup()
  expect(await show(undefined, [limits({ windows: [], problem: 'failed', checkedAt: null })])).toContain('Couldn’t read the plan limits from Acme.')
  cleanup()
  const old = await show(undefined, [limits({ problem: 'failed', checkedAt: at(-60) })])
  expect(old).toContain('46% left')
  expect(old).toContain('Couldn’t get newer numbers from Acme.Reported by Acme, 1 hour ago')
  cleanup()
  expect(await show(undefined, [limits()], 'disconnected')).toContain('Acme isn’t connected.')
  expect(screen.queryByRole('meter')).toBeNull()
})

it('asks the provider again and keeps the numbers when that fails', async () => {
  const ask = vi.spyOn(api.ai, 'limits').mockRejectedValueOnce(new ApiError('network', 'Offline'))
  await show(undefined, [limits()])
  const again = () => act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Check Acme limits now' }))
    await vi.advanceTimersByTimeAsync(10)
  })
  await again()
  expect(screen.getByText('Couldn’t get newer numbers from Acme.')).toBeTruthy()
  expect(screen.getByText('46% left')).toBeTruthy()
  ask.mockResolvedValueOnce([limits({ windows: [{ id: 'a', label: '5 hours', usedPercent: 60, resetsAt: null, planWide: true }] })])
  await again()
  expect(ask).toHaveBeenLastCalledWith(true)
  expect(screen.getByText('40% left')).toBeTruthy()
  expect(screen.queryByText(/Couldn’t/)).toBeNull()
})
