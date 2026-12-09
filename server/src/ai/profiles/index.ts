import type { Services } from '../../services'
import type { RunProfiles } from '../contract'

const missing = (kind: string) => () => {
  throw new Error(`The ${kind} profile isn’t written yet.`)
}

/** What the AI may do in a project and in a chat. */
export const createProfiles = (_s: Services): RunProfiles => ({ build: { setup: missing('build') }, chat: { setup: missing('chat') } })
