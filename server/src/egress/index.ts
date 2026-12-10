import type { Config } from '../config'
import { fetchPage, type FetchedPage } from './page'
import { createPolicy } from './policy'

export { EgressProxy } from './proxy'
export { createPolicy, EgressError } from './policy'
export type { FetchedPage } from './page'

/**
 * Opens public web pages as text, for the chat. Throws `EgressError`, an `ApiError` whose
 * message can go to the AI as it is. What comes back is untrusted.
 */
export function createPageReader(config: Config): (url: string, signal?: AbortSignal) => Promise<FetchedPage> {
  const policy = createPolicy(config)
  return (url, signal) => fetchPage(url, { policy, signal })
}
