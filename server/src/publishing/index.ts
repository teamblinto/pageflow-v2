import { Hono } from 'hono'
import type { AppEnv } from '../http/context'
import type { Services } from '../services'
import { unbuilt } from '../unbuilt'

export const createPublishing = (_s: Services): Services['publishing'] => unbuilt('publishing')
/** App host, /open/:slug: checks the session and forwards members to a signed private page. */
export const openRoutes = (_s: Services): Hono<AppEnv> => new Hono<AppEnv>()
/** Everything on the public page host. */
export const publicPages = (_s: Services): Hono<AppEnv> => new Hono<AppEnv>()
/** Everything on the private page host: private pages and previews. */
export const privatePages = (_s: Services): Hono<AppEnv> => new Hono<AppEnv>()
