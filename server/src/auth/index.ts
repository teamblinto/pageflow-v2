import { Hono } from 'hono'
import type { AppEnv } from '../http/context'
import type { Services } from '../services'
import { unbuilt } from '../unbuilt'

export const createAuth = (_s: Services): Services['auth'] => unbuilt('auth')
/** Google's two redirects: /api/auth/google/start and /api/auth/google/callback. */
export const authRoutes = (_s: Services): Hono<AppEnv> => new Hono<AppEnv>()
