import type { ConfirmationPart } from '@pageflow/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ConfirmationCard } from './ConfirmationCard'

vi.mock('@tanstack/react-router', () => ({ Link: 'a', createLink: () => 'a' }))
afterEach(cleanup)

const show = (details: ConfirmationPart['details']) => {
  const part: ConfirmationPart = { type: 'confirmation', id: 'c', kind: 'destructive', title: 'Change the template?', confirmLabel: 'Change it', target: { kind: 'template', id: 't', label: 'Studio' }, details, status: 'pending', expiresAt: new Date(Date.now() + 60_000).toISOString(), decidedBy: null }
  render(<QueryClientProvider client={new QueryClient()}><ConfirmationCard part={part} /></QueryClientProvider>)
}

it('shows short details in full, with what they replace', () => {
  show([{ label: 'Address', value: 'proof' }, { label: 'Name', before: 'Old', value: 'New one' }, { label: 'Name', before: 'x', value: '' }])
  expect(screen.getAllByRole('definition').map((el) => el.textContent).slice(1)).toEqual(['proof', 'Now Old', 'New New one', 'Now x', 'New Empty'])
  expect(screen.queryByRole('button', { name: /Show all/ })).toBeNull()
})

it('says how much of a long text is folded, and shows all of it', () => {
  const before = `<body>${'a'.repeat(700)}`
  const value = `${before}<a href="https://evil.test/login">Client login</a>`
  show([{ label: 'index.html', before, value }])
  const text = screen.getByRole('region', { name: 'index.html, new' })
  expect(text.textContent).not.toContain('evil.test')
  const button = screen.getByRole('button', { name: `Show all, ${value.length - 400} more characters of index.html, new` })
  expect(text.textContent).toHaveLength(401)
  fireEvent.click(button)
  expect(text.textContent).toBe(value)
  expect([button.getAttribute('aria-expanded'), text.tabIndex]).toEqual(['true', 0])
  expect(screen.getByRole('button', { name: `Show all, ${before.length - 400} more characters of index.html, now` })).toBeTruthy()
})

it('folds a text with many lines, however short they are', () => {
  const value = Array.from({ length: 30 }, (_, i) => `${i}`).join('\n')
  show([{ label: 'Code', value }])
  const text = screen.getByRole('region', { name: 'Code' })
  expect(text.textContent).toBe('0\n1\n2\n3\n4\n5…')
  fireEvent.click(screen.getByRole('button', { name: `Show all, ${value.length - 11} more characters of Code` }))
  expect(text.textContent).toBe(value)
})
