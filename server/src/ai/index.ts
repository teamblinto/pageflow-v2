import type { Services } from '../services'
import { unbuilt } from '../unbuilt'

export const createAi = (_s: Services): Pick<Services, 'ai' | 'threads'> => ({ ai: unbuilt('ai'), threads: unbuilt('threads') })
