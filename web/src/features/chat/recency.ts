import type { ThreadSummary } from '@pageflow/shared'

/** Groups by calendar day in the reader's time zone. Keeps the given order and leaves out empty groups. */
export function groupByRecency(threads: ThreadSummary[], now = new Date()): { label: string; threads: ThreadSummary[] }[] {
  const midnight = (daysAgo: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime()
  const starts: [string, number][] = [['Today', midnight(0)], ['Yesterday', midnight(1)], ['Last 7 days', midnight(7)], ['Earlier', -Infinity]]
  const labelFor = (thread: ThreadSummary) => starts.find(([, since]) => Date.parse(thread.updatedAt) >= since)?.[0]
  return starts.map(([label]) => ({ label, threads: threads.filter((t) => labelFor(t) === label) })).filter((g) => g.threads.length > 0)
}
