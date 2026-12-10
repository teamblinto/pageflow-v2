import { ApiError, type FigmaConnection } from '@pageflow/shared'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { queryClient, useLiveUpdates } from '@/api/queries'
import { renderApp, settle, signIn } from '@/test/ui'
import ConnectionsPage from './ConnectionsPage'

/** With the live updates that the app adds around every page. */
function Live() {
  useLiveUpdates()
  return <ConnectionsPage />
}
const show = async (connection?: FigmaConnection) => {
  if (connection) vi.spyOn(api.figma, 'get').mockResolvedValue(connection)
  renderApp(<Live />, queryClient)
  await screen.findByRole('heading', { name: 'Figma' })
}
const click = (name: string) => settle(() => void fireEvent.click(screen.getByRole('button', { name })))
const paste = (value: string) => fireEvent.change(screen.getByLabelText(/Address of the last page/), { target: { value } })
const EXPIRED: FigmaConnection = { status: 'expired', account: 'me@figma.test', connectedAt: new Date().toISOString() }

beforeEach(async () => {
  await signIn()
  await api.figma.disconnect()
})
afterEach(() => {
  cleanup()
  queryClient.clear()
  vi.restoreAllMocks()
})

it('connects with the address of the last page, and asks before disconnecting', async () => {
  const complete = vi.spyOn(api.figma, 'complete')
  await show()
  expect(screen.getByText('Not connected')).toBeTruthy()
  await click('Connect Figma')
  expect((await screen.findByRole('link', { name: /Open Figma sign-in/ })).getAttribute('href')).toBe('https://www.figma.com/')
  await click('Connect')
  expect(screen.getByText('Paste the address of the last page.')).toBeTruthy()
  expect(complete).not.toHaveBeenCalled()
  paste(' http://localhost:1/callback?code=x ')
  await click('Connect')
  expect(complete).toHaveBeenCalledWith('http://localhost:1/callback?code=x')
  expect(await screen.findByText('Figma is connected')).toBeTruthy()
  expect(await screen.findByText(/maya@fieldnote\.example, connected/)).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()

  const disconnect = vi.spyOn(api.figma, 'disconnect')
  await click('Disconnect Figma')
  expect(disconnect).not.toHaveBeenCalled()
  await click('Disconnect')
  expect(await screen.findByText('Figma is disconnected')).toBeTruthy()
})

it('closes by itself when the sign-in finished on this computer', async () => {
  await show()
  await click('Connect Figma')
  await screen.findByRole('dialog')
  // What the server does when the browser came back to it.
  await settle(() => void api.figma.complete(''))
  expect(await screen.findByText('Figma is connected')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('lets a mistake be corrected, and starts again when the sign-in is over', async () => {
  vi.spyOn(api.figma, 'connect').mockResolvedValueOnce({ url: 'https://www.figma.com/first' }).mockResolvedValueOnce({ url: 'https://www.figma.com/second' })
  const complete = vi.spyOn(api.figma, 'complete').mockRejectedValueOnce(new ApiError('invalid', 'No.', { address: 'Copy the whole address.' })).mockRejectedValueOnce(new ApiError('expired', 'This sign-in has ended.'))
  await show()
  await click('Connect Figma')
  await screen.findByRole('dialog')
  paste('http://localhost')
  await click('Connect')
  expect(await screen.findByText('Copy the whole address.')).toBeTruthy()
  await click('Connect')
  expect((await screen.findByRole('alert')).textContent).toBe('This sign-in has ended.')
  expect(complete).toHaveBeenCalledTimes(2)
  await click('Start again')
  expect((await screen.findByRole('link', { name: /Open Figma sign-in/ })).getAttribute('href')).toBe('https://www.figma.com/second')
  const cancel = vi.spyOn(api.figma, 'cancel')
  await click('Cancel')
  expect(cancel).toHaveBeenCalledOnce()
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('offers to reconnect or disconnect an expired login', async () => {
  await show(EXPIRED)
  expect(screen.getByText('Sign-in expired')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Reconnect Figma' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Disconnect Figma' })).toBeTruthy()
})
