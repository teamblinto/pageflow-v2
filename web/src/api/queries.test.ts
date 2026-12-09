import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { storeSaved } from './queries'

interface Saved {
  rev: number
  by: string
}
const KEY = ['projects', 'detail', 'one']

it('a refetch from before a save doesn’t bring back older data', async () => {
  const client = new QueryClient()
  const answers: ((value: Saved) => void)[] = []
  const observer = new QueryObserver<Saved>(client, { queryKey: KEY, queryFn: () => new Promise<Saved>((resolve) => answers.push(resolve)) })
  const stop = observer.subscribe(() => undefined)
  answers[0]?.({ rev: 1, by: 'load' })
  await vi.waitFor(() => expect(client.getQueryData(KEY)).toEqual({ rev: 1, by: 'load' }))
  void client.invalidateQueries({ queryKey: KEY })
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  storeSaved<Saved>(client, KEY, { rev: 2, by: 'save' })
  answers[1]?.({ rev: 1, by: 'old refetch' })
  await vi.waitFor(() => expect(answers).toHaveLength(3))
  expect(client.getQueryData(KEY)).toEqual({ rev: 2, by: 'save' })
  answers[2]?.({ rev: 3, by: 'new refetch' })
  await vi.waitFor(() => expect(client.getQueryData(KEY)).toEqual({ rev: 3, by: 'new refetch' }))
  stop()
  client.clear()
})

it('a late answer doesn’t replace a newer one', () => {
  const client = new QueryClient()
  storeSaved<Saved>(client, KEY, { rev: 3, by: 'newer' })
  storeSaved<Saved>(client, KEY, { rev: 2, by: 'late' })
  expect(client.getQueryData(KEY)).toEqual({ rev: 3, by: 'newer' })
  client.clear()
})
