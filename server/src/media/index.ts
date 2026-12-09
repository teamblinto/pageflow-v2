import { Hono } from 'hono'
import type { AppEnv } from '../http/context'
import type { Media, Services } from '../services'
import { unbuilt } from '../unbuilt'

export const createMedia = (_s: Services): Media => unbuilt('media')
/** POST /api/upload/media, POST /api/upload/form/:publicId and GET /media/:name. */
export const mediaRoutes = (_s: Services): Hono<AppEnv> => new Hono<AppEnv>()
