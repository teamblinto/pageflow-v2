import type { Services } from '../services'
import { createRuntime } from './runtime'

export function createAi(s: Services): Pick<Services, 'ai' | 'threads'> {
  const { ai, threads } = createRuntime(s)
  return { ai, threads }
}
