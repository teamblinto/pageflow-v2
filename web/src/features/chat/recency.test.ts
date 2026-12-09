import { expect, it } from 'vitest'
import { groupByRecency } from './recency'

const thread = (id: string, updated: Date) => ({ id, kind: 'chat' as const, title: id, updatedAt: updated.toISOString(), activeRun: null })

it('groups by calendar day, not by 24 hours', () => {
  const now = new Date(2026, 2, 10, 0, 30)
  const threads = [
    thread('now', new Date(2026, 2, 10, 0, 10)),
    thread('late last night', new Date(2026, 2, 9, 23, 59)),
    thread('six days', new Date(2026, 2, 4, 12)),
    thread('old', new Date(2025, 11, 1)),
  ]
  expect(groupByRecency(threads, now).map((g) => [g.label, g.threads.map((t) => t.id)])).toEqual([
    ['Today', ['now']],
    ['Yesterday', ['late last night']],
    ['Last 7 days', ['six days']],
    ['Earlier', ['old']],
  ])
  expect(groupByRecency([], now)).toEqual([])
})
