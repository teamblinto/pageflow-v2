import { ApiError } from '@pageflow/shared'

interface Autosave<V, R, N extends { rev: number }> {
  save: (rev: number, value: V) => Promise<R>
  load: () => Promise<N>
  /** Whether the server has this value now. */
  has: (now: N, value: V) => boolean
}
/**
 * When the connection breaks after a save arrived, the next save looks like a conflict with
 * somebody else. If the server has exactly what was sent, the conflict was with ourselves.
 */
export function surviveLostAnswer<V, R, N extends { rev: number }>({ save, load, has }: Autosave<V, R, N>): (rev: number, value: V) => Promise<R> {
  let unanswered: V[] = []
  return async (rev, value) => {
    try {
      const result = await save(rev, value)
      unanswered = []
      return result
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null
      if (code === 'network') unanswered = [...unanswered.slice(-4), value]
      if (code !== 'conflict' || unanswered.length === 0) throw error
      const now = await load()
      const ours = unanswered.some((sent) => has(now, sent))
      unanswered = []
      if (!ours) throw error
      return save(now.rev, value)
    }
  }
}
