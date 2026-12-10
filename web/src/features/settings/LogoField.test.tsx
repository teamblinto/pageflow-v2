import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { queryClient, useWorkspace } from '@/api/queries'
import { renderApp, settle, signIn } from '@/test/ui'
import { LogoField } from './LogoField'

vi.mock('@tanstack/react-router', () => ({ createLink: () => () => null }))

function Shown() {
  const workspace = useWorkspace().data
  return workspace ? <LogoField logo={workspace.logo} /> : null
}
const choose = async (type: string, size = 4) => {
  const input = await screen.findByLabelText('Logo file')
  await settle(() => void fireEvent.change(input, { target: { files: [new File([new Uint8Array(size)], 'logo', { type })] } }))
}
const picture = () => document.querySelector('img')?.getAttribute('src')
const saved = async () => (await api.workspace.get()).logo

beforeEach(async () => {
  await signIn()
  await api.workspace.update({ logo: null })
  queryClient.clear()
  renderApp(<Shown />, queryClient)
})
afterEach(cleanup)

it('uploads, changes, removes and brings back the logo', async () => {
  await screen.findByRole('button', { name: 'Upload logo' })
  await choose('image/png')
  await screen.findByRole('button', { name: 'Change logo' })
  const first = await saved()
  expect([first?.startsWith('data:image/png'), picture()]).toEqual([true, first])
  await choose('image/webp')
  await vi.waitFor(() => expect(picture()).toMatch(/^data:image\/webp/))
  const second = await saved()
  fireEvent.click(screen.getByRole('button', { name: 'Remove logo' }))
  const upload = await screen.findByRole('button', { name: 'Upload logo' })
  expect([await saved(), document.activeElement]).toEqual([null, upload])
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
  await vi.waitFor(() => expect(picture()).toBe(second))
})

it('explains a file that can’t be a logo, and keeps the one from before', async () => {
  await choose('image/png')
  await screen.findByRole('button', { name: 'Change logo' })
  const before = await saved()
  await choose('image/svg+xml')
  expect(screen.getByRole('alert').textContent).toBe('Use a PNG, JPG, WebP, GIF or AVIF image.')
  await choose('image/png', 5 * 1024 * 1024 + 1)
  expect(screen.getByRole('alert').textContent).toBe('Images can be up to 5 MB.')
  vi.spyOn(api.workspace, 'update').mockRejectedValueOnce(new Error('It didn’t save.'))
  await choose('image/png')
  expect((await screen.findByText('It didn’t save.')).getAttribute('role')).toBe('alert')
  expect([picture(), await saved()]).toEqual([before, before])
})
