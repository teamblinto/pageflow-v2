import type { ApiClient } from '@pageflow/shared'
import { createHttpClient } from './http/client'

/** In mock mode, for tests, `vite.config.ts` puts `mock/index.ts` in the place of this file. */
export const api: ApiClient = createHttpClient()
