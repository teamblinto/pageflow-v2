import { MAX, type AiConnection, type ModelOption, type Run, type ThreadDetail, type ToolPart } from '@pageflow/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { keys } from '@/api/queries'
import { ToastProvider } from '@/ui/Toast'
import { ChatLog } from './ChatLog'
import { Composer } from './Composer'
import { useModelChoice } from './useModelChoice'

vi.mock('@tanstack/react-router', () => ({ Link: 'a', createLink: () => ({ children }: { children: ReactNode }) => <a href="/settings/ai">{children}</a> }))
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
HTMLElement.prototype.scrollTo = () => undefined

let client: QueryClient
const connection = (provider: 'claude' | 'codex', status: AiConnection['status']): AiConnection => ({ provider, name: provider === 'claude' ? 'Claude' : 'Codex', status, account: null, plan: null, connectedAt: null, resetsAt: null })
const model = (provider: 'claude' | 'codex', available: boolean): ModelOption => ({ id: provider, provider, label: provider === 'claude' ? 'Claude Opus' : 'Codex', description: '', available, isDefault: provider === 'claude', efforts: [], defaultEffort: null, fastMode: false, more: false })
function world(claude: AiConnection['status'], codex: AiConnection['status'], role = 'owner') {
  client.setQueryData(keys.me, { id: 'u', role })
  client.setQueryData(keys.members, [{ id: 'o', name: 'Maya Owner', role: 'owner' }])
  client.setQueryData(keys.workspace, { membersCanUseAi: true })
  client.setQueryData(keys.connections, [connection('claude', claude), connection('codex', codex)])
  client.setQueryData(keys.limits, [])
  client.setQueryData(keys.models, [model('claude', claude === 'connected'), model('codex', codex === 'connected')])
}
const run = (patch: Partial<Run>): Run => ({ id: 'r', threadId: 't', kind: 'change', status: 'failed', modelId: 'claude', effort: null, fast: false, usage: null, startedBy: 'u', startedAt: '', finishedAt: '', progress: null, error: null, ...patch })
const thread = (lastRun: Run | null, parts: ToolPart[] = []): ThreadDetail => ({
  id: 't', kind: 'build', title: 'T', updatedAt: '', projectId: null, activeRun: null, lastRun, usage: { inputTokens: 0, cachedTokens: 0, outputTokens: 0, reported: 0, unreported: 0 },
  messages: parts.length ? [{ id: 'm', threadId: 't', role: 'assistant', authorId: null, refs: [], parts, createdAt: '', runId: 'r' }] : [],
})
const Log = ({ thread }: { thread: ThreadDetail }) => <ChatLog thread={thread} choice={useModelChoice(thread.lastRun)} />
const show = (ui: ReactNode) => render(<QueryClientProvider client={client}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>).container
const button = () => screen.queryByRole('button')?.textContent ?? null

beforeEach(() => {
  localStorage.clear()
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
})
afterEach(() => {
  cleanup()
  client.clear()
})

describe('a reply that stopped', () => {
  const limit = { code: 'ai_limit', message: 'The Claude plan limit is reached. Everything done so far is saved. You can go on when the limit resets.' } as const
  it('can’t be tried again while AI can’t be used', () => {
    world('limited', 'disconnected')
    expect(show(<Log thread={thread(run({ error: limit }))} />).textContent).toContain(limit.message)
    expect(button()).toBeNull()
  })
  it('explains once what its own model needs when only another one works', () => {
    world('expired', 'connected', 'member')
    const text = show(<Log thread={thread(run({ error: { code: 'ai_unavailable', message: 'The Claude sign-in has expired.' } }))} />).textContent
    expect(text).toContain('This isn’t finished. Everything done so far is saved. The Claude sign-in has expired. Ask Maya Owner to reconnect it.')
    expect(text?.split('expired')).toHaveLength(2)
    expect(button()).toBe('Try again with Codex')
  })
  it('names the allowance that is used up and when it starts again', async () => {
    const again = vi.spyOn(api.threads, 'continueRun').mockResolvedValue()
    world('limited', 'connected')
    const view = (resetsAt: string | null) => {
      client.setQueryData(keys.limits, [{ provider: 'claude', checkedAt: '', problem: null, windows: [{ id: 'a', label: '5 hours', usedPercent: 40, resetsAt, planWide: true }, { id: 'b', label: 'Week', usedPercent: 100, resetsAt, planWide: true }] }])
      cleanup()
      return show(<Log thread={thread(run({ error: limit }))} />).textContent
    }
    expect(view(null)).toContain('saved. The Claude plan limit is reached (Week). Claude didn’t report when it resets.')
    expect(view(new Date(2090, 0, 2, 6, 12).toISOString())).toContain('(Week). It resets at 06:12 on 2 January.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again with Codex' }))
    await vi.waitFor(() => expect(again).toHaveBeenCalledWith('r', { modelId: 'codex' }))
  })
  it('doesn’t repeat an old reason once AI works again', () => {
    world('connected', 'disconnected')
    const text = show(<Log thread={thread(run({ error: limit }))} />).textContent
    expect(text).toContain('AI wasn’t available, so this isn’t finished.')
    expect(text).not.toContain('limit')
    expect(button()).toBe('Try again')
  })
  it('says Continue when it ran out of steps, with the reason', () => {
    world('connected', 'disconnected')
    const message = 'This needs more steps than one reply can have. Continue to let it go on.'
    expect(show(<Log thread={thread(run({ status: 'interrupted', error: { code: 'network', message } }))} />).textContent).toContain(message)
    expect(button()).toBe('Continue')
  })
})

it('shows a one-time link outside the steps that fold', () => {
  world('connected', 'disconnected')
  const part = (id: string, once?: string): ToolPart => ({ type: 'tool', id, label: 'Created a share link', detail: '', status: 'done', target: null, ...(once ? { once } : {}) })
  show(<Log thread={thread(null, [part('a'), part('b', 'https://share.example/secret')])} />)
  const link = screen.getByLabelText<HTMLInputElement>('New link')
  expect(link.value).toBe('https://share.example/secret')
  expect(link.closest('details')).toBeNull()
  expect(screen.getByText('You can copy this link only now.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy()
})

it('doesn’t cut or send a message that is too long, and says so', () => {
  const onSubmit = vi.fn()
  const composer = (length: number) => <Composer label="Message" value={'a'.repeat(length)} onChange={() => undefined} onSubmit={onSubmit} />
  const view = render(composer(MAX.message + 1234))
  const box = screen.getByLabelText<HTMLTextAreaElement>('Message')
  expect(box.value).toHaveLength(MAX.message + 1234)
  expect(box.maxLength).toBe(-1)
  expect(screen.getByRole('alert').textContent).toContain('The limit is 20,000 characters.')
  expect(document.getElementById(box.getAttribute('aria-describedby') ?? '')?.textContent).toContain('1,234 over')
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(onSubmit).not.toHaveBeenCalled()
  view.rerender(composer(MAX.message))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(onSubmit).toHaveBeenCalledOnce()
})
