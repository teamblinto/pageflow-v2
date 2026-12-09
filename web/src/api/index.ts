import type { ApiClient } from '@pageflow/shared'
import { mockClient } from './mock/client'

/** Swap this line for the HTTP client. Nothing else in the UI knows about the mock. */
export const api: ApiClient = mockClient
