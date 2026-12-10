import { ApiError } from '@pageflow/shared'
import type { UseQueryResult } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { Dialog } from './Dialog'
import { ErrorState, Loaded } from './Feedback'

afterEach(cleanup)
// jsdom can't open dialogs.
Object.assign(HTMLDialogElement.prototype, { showModal: () => undefined, close: () => undefined })

const query = (error: ApiError | null, data: string | undefined = 'Page') => ({ data, error, refetch: () => undefined }) as unknown as UseQueryResult<string, ApiError>
const gone = new ApiError('not_found', 'This form doesn’t exist or was deleted.')
function Editor() {
  const [text, setText] = useState('')
  return (
    <>
      <textarea aria-label="Text" value={text} onChange={(e) => setText(e.target.value)} />
      <Dialog open onClose={() => undefined} title="Options" />
    </>
  )
}
const editor = (error: ApiError | null) => (
  <Loaded query={query(error)} loading={null} error={(e) => <ErrorState error={e} action={<a href="/forms">Forms</a>} />}>
    {() => <Editor />}
  </Loaded>
)
const text = () => screen.getByLabelText<HTMLTextAreaElement>('Text')

it('says that an open screen was deleted, and keeps what was typed', () => {
  const view = render(editor(null))
  fireEvent.change(text(), { target: { value: 'Not saved yet' } })
  view.rerender(editor(gone))
  expect(screen.getByRole('alert').textContent).toContain('This was deleted')
  expect(screen.getByRole('link', { name: 'Forms' })).toBeTruthy()
  expect(text().closest('[hidden]')).not.toBeNull()
  // It would make everything outside it, so also the message, impossible to press.
  expect(document.querySelector('dialog')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Show what was open' }))
  expect(text().closest('[hidden]')).toBeNull()
  expect(text().value).toBe('Not saved yet')
  expect(screen.getByRole('status').textContent).toContain('nothing here can be saved')

  // Restored from the trash.
  view.rerender(editor(null))
  expect(screen.queryByRole('status')).toBeNull()
  expect(text().value).toBe('Not saved yet')
})

it('keeps showing data when a refetch fails for another reason', () => {
  const view = render(editor(null))
  fireEvent.change(text(), { target: { value: 'Typed' } })
  view.rerender(editor(new ApiError('network', 'Couldn’t reach the server.')))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(text().value).toBe('Typed')
})

it('replaces a deleted part of a screen', () => {
  render(<Loaded query={query(gone)} loading={null}>{(data) => data}</Loaded>)
  expect(screen.queryByText('Page')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain(gone.message)
})
