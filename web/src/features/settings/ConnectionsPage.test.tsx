import { ApiError, type FigmaConnection } from '@pageflow/shared'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { renderApp, settle, signIn } from '@/test/ui'
import ConnectionsPage from './ConnectionsPage'

const show = async (connection?: FigmaConnection, outcome: string | null = null) => {
  if (connection) vi.spyOn(api.figma, 'get').mockResolvedValue(connection)
  renderApp(<ConnectionsPage outcome={outcome} />)
  await screen.findByRole('heading', { name: 'Figma' })
}
const click = (name: string) => settle(() => void fireEvent.click(screen.getByRole('button', { name })))
const EXPIRED: FigmaConnection = { status: 'expired', account: 'me@figma.test', connectedAt: new Date().toISOString() }

beforeEach(async () => {
  location.hash = ''
  await signIn()
  await api.figma.disconnect()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('goes to Figma, shows the account afterwards, and asks before disconnecting', async () => {
  await show()
  expect(screen.getByText('Not connected')).toBeTruthy()
  const connect = vi.spyOn(api.figma, 'connect').mockResolvedValue({ url: '#figma' })
  await click('Connect Figma')
  await vi.waitFor(() => expect(location.hash).toBe('#figma'))
  connect.mockRestore()
  cleanup()

  await api.figma.connect()
  await show(undefined, 'connected')
  expect(await screen.findByText(/maya@fieldnote\.example, connected/)).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  const disconnect = vi.spyOn(api.figma, 'disconnect')
  await click('Disconnect Figma')
  expect(disconnect).not.toHaveBeenCalled()
  await click('Disconnect')
  expect(await screen.findByText('Figma is disconnected')).toBeTruthy()
})

it('offers to reconnect or disconnect an expired login', async () => {
  await show(EXPIRED)
  expect(screen.getByText('Sign-in expired')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Reconnect Figma' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Disconnect Figma' })).toBeTruthy()
})

it('explains how coming back from Figma went, but only with its own words', async () => {
  await show(undefined, 'cancelled')
  expect(screen.getByRole('alert').textContent).toBe('Connecting Figma was cancelled.')
  cleanup()
  await show(undefined, '<b>free text</b>')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('says when Figma refuses this app, and connects with an approved one', async () => {
  await show()
  const connect = vi.spyOn(api.figma, 'connect').mockRejectedValueOnce(new ApiError('forbidden', 'Figma hasn’t approved this app.'))
  await click('Connect Figma')
  expect((await screen.findByRole('alert')).textContent).toBe('Figma hasn’t approved this app.')
  fireEvent.click(screen.getByText('Use your own Figma app'))
  await click('Connect with this app')
  expect(screen.getByText('Enter the client ID.')).toBeTruthy()
  expect(connect).toHaveBeenCalledTimes(1)
  fireEvent.change(screen.getByLabelText(/Client ID/), { target: { value: ' app ' } })
  fireEvent.change(screen.getByLabelText(/Client secret/), { target: { value: 'secret' } })
  connect.mockResolvedValueOnce({ url: '#own' })
  await click('Connect with this app')
  expect(connect).toHaveBeenLastCalledWith({ id: 'app', secret: 'secret' })
  await vi.waitFor(() => expect(location.hash).toBe('#own'))
})
