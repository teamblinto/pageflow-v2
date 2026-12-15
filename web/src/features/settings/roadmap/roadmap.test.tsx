import type { Id } from '@pageflow/shared'
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { queryClient } from '@/api/queries'
import { resetStore } from '@/api/mock/store'
import { formatDay } from '@/lib/format'
import { renderApp, signIn } from '@/test/ui'
import { progressOf } from './progress'
import RoadmapPage from './RoadmapPage'

const role = vi.hoisted(() => ({ now: 'owner' }))
const navigate = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/react-router', () => ({ createLink: () => () => null, useNavigate: () => navigate }))
vi.mock('@/app/AppShell', () => ({ useUser: () => ({ role: role.now }) }))

// jsdom has none, and menus watch their size.
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })

const saved = async (id: Id) => (await api.roadmap.get()).flatMap((p) => p.items).find((i) => i.id === id)
const menu = async (title: string, item: string) => {
  fireEvent.click(await screen.findByRole('button', { name: `Options for ${title}` }))
  fireEvent.click(screen.getByRole(/^(Edit|Rename|Move|Delete)/.test(item) ? 'menuitem' : 'menuitemradio', { name: item }))
}
const open = async (view: 'list' | 'board' = 'list') => {
  renderApp(<RoadmapPage view={view} />, queryClient)
  await screen.findByRole('button', { name: 'App redesign' })
}

beforeEach(async () => {
  role.now = 'owner'
  await resetStore()
  await signIn()
  queryClient.clear()
})
afterEach(cleanup)
afterAll(() => vi.unstubAllEnvs())

describe('progress', () => {
  const steps = (done: number, total: number) => [{ steps: Array.from({ length: total }, (_, i) => ({ id: String(i), title: '', done: i < done })) }]
  it('counts steps, and never says 100% too early', () => {
    expect(progressOf(steps(1, 3))).toEqual({ done: 1, total: 3, percent: 33 })
    expect(progressOf(steps(299, 300)).percent).toBe(99)
    expect(progressOf(steps(3, 3)).percent).toBe(100)
    expect(progressOf([])).toEqual({ done: 0, total: 0, percent: 0 })
  })
  it('shows a planned day the same in every time zone', () => {
    for (const zone of ['Pacific/Honolulu', 'UTC', 'Pacific/Kiritimati']) {
      vi.stubEnv('TZ', zone)
      expect(formatDay('2027-01-15')).toBe('15 Jan 2027')
    }
  })
})

describe('members', () => {
  it.each(['list', 'board'] as const)('read the %s without anything to change', async (view) => {
    role.now = 'member'
    await open(view)
    for (const toggle of screen.getAllByRole('button')) {
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      fireEvent.click(toggle)
    }
    expect(screen.getByText('Approve the new design')).toBeTruthy()
    expect(screen.queryAllByRole('checkbox')).toEqual([])
    expect(screen.getByText(/Only the owner can change the roadmap/)).toBeTruthy()
  })
})

describe('the owner', () => {
  it('ticks a step, and progress follows', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Form emails' }))
    const bar = screen.getByRole('progressbar', { name: 'Progress of Form emails' })
    expect(bar.getAttribute('aria-valuenow')).toBe('50')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Send an optional confirmation email' }))
    await vi.waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('100'))
    expect((await saved('rit_emails'))?.steps.every((s) => s.done)).toBe(true)
  })

  it('puts a tick back that wasn’t saved', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Form emails' }))
    vi.spyOn(api.roadmap, 'setStepDone').mockRejectedValueOnce(new Error('It didn’t save.'))
    const box = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Send an optional confirmation email' })
    fireEvent.click(box)
    await screen.findByText('It didn’t save.')
    expect(box.checked).toBe(false)
  })

  it('says when an item has no steps', async () => {
    await open()
    const row = screen.getByRole('button', { name: 'Webflow' }).closest('li')!
    expect(within(row).getByText('No steps yet')).toBeTruthy()
    expect(within(row).queryByRole('progressbar')).toBeNull()
  })

  it('edits an item without losing a step ticked elsewhere', async () => {
    await open()
    await menu('Form emails', 'Edit')
    const dialog = await screen.findByRole('dialog', { name: 'Edit item' })
    await api.roadmap.setStepDone('rst_emails_2', true)
    fireEvent.change(within(dialog).getByLabelText(/^Title/), { target: { value: 'Emails from forms' } })
    fireEvent.change(within(dialog).getByLabelText(/^Planned date/), { target: { value: '2027-03-01' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move step 2 up' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add step' }))
    fireEvent.change(within(dialog).getByLabelText('Step 3'), { target: { value: 'Tell everyone' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add step' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await screen.findByRole('button', { name: 'Emails from forms' })
    const item = await saved('rit_emails')
    expect(item?.plannedDate).toBe('2027-03-01')
    expect(item?.steps.map((s) => [s.title, s.done])).toEqual([['Send an optional confirmation email', true], ['Email the team when someone fills in a form', true], ['Tell everyone', false]])
  })

  it('needs a title', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Add item to Phase 3: More integrations' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add item' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add item' }))
    expect(within(dialog).getByRole('alert').textContent).toBe('Enter a title.')
    fireEvent.change(within(dialog).getByLabelText(/^Title/), { target: { value: 'HubSpot' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add item' }))
    await screen.findByRole('button', { name: 'HubSpot' })
    expect((await api.roadmap.get())[2]?.items.at(-1)).toMatchObject({ title: 'HubSpot', status: 'not_started', plannedDate: null, steps: [] })
  })

  it('moves and deletes items and phases', async () => {
    await open()
    await menu('Webflow', 'Move up')
    await vi.waitFor(async () => expect((await api.roadmap.get())[2]?.items.map((i) => i.title)).toEqual(['Webflow', 'Shopify']))
    await menu('Shopify', 'Delete')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Shopify' })).toBeNull())
    await menu('Phase 1: Redesign, role management and export', 'Delete')
    expect((await screen.findByRole('dialog')).textContent).toContain('Its 3 items and all their steps are deleted too.')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await api.roadmap.get()).toHaveLength(3)
  })

  it('changes status on the board, and focus follows the card', async () => {
    await open('board')
    const column = (name: string) => screen.getByRole('region', { name })
    expect(within(column('In progress')).getByRole('button', { name: 'Form emails' })).toBeTruthy()
    await menu('Form emails', 'Complete')
    const moved = await within(column('Complete')).findByRole('button', { name: 'Options for Form emails' })
    await vi.waitFor(() => expect(document.activeElement).toBe(moved))
    expect((await saved('rit_emails'))?.status).toBe('complete')
  })

  it('keeps the view in the address', async () => {
    await open()
    fireEvent.click(screen.getByRole('radio', { name: 'Board' }))
    expect(navigate).toHaveBeenCalledWith({ to: '/settings/roadmap', search: { view: 'board' }, replace: true })
  })
})
