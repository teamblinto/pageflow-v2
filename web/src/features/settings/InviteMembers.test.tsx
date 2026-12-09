import { ApiError } from '@pageflow/shared'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/api'
import { renderApp, settle, signIn } from '@/test/ui'
import { InviteMembers } from './InviteMembers'

const invite = async (email: string) => {
  renderApp(<InviteMembers>{null}</InviteMembers>)
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } })
  await settle(() => void fireEvent.click(screen.getByRole('button', { name: 'Create invite' })))
}
beforeEach(signIn)
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('says that the link is also emailed', async () => {
  await invite('new@studio.example')
  expect(await screen.findByText(/We’re emailing this link to new@studio.example/)).toBeTruthy()
  expect(screen.getByLabelText<HTMLInputElement>('Invite link').value).toContain('/invite/')
})

it('shows a refusal that belongs to no field', async () => {
  vi.spyOn(api.members, 'invite').mockRejectedValueOnce(new ApiError('invalid', 'Some text is too long.', { value: 'Use at most 254 characters.' }))
  await invite('new@studio.example')
  expect(await screen.findByText('Some text is too long.')).toBeTruthy()
})
