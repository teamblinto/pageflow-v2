import { ApiError } from '@pageflow/shared'
import { Hono } from 'hono'
import { authRoutes } from '../auth'
import { figmaRoutes } from '../figma/routes'
import { mediaRoutes } from '../media'
import { openRoutes, privatePages, publicPages } from '../publishing'
import type { Services } from '../services'
import { createRequestContext, type AppEnv } from './context'
import { errorHandler } from './errors'
import { rpcRoutes } from './rpc'
import { appCsp, clientIp, originCheck, siteOf, type SiteName } from './security'
import { StaticFiles } from './static'

/** The only host with a session, an API and the web app. */
function appSite(s: Services): Hono<AppEnv> {
  const { config } = s
  const csp = appCsp(config)
  const web = config.webDir ? new StaticFiles(config.webDir) : null
  const app = new Hono<AppEnv>()
  app.onError(errorHandler(s.log))
  app.use('*', async (c, next) => {
    await next()
    // Routes that send files set a stricter policy of their own.
    if (!c.res.headers.has('Content-Security-Policy')) c.header('Content-Security-Policy', csp)
    c.header('X-Frame-Options', 'DENY')
    c.header('Cross-Origin-Opener-Policy', 'same-origin')
    if (c.req.path.startsWith('/api/') || !c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store')
  })
  app.use('*', originCheck(config))
  app.use('*', async (c, next) => {
    c.set('rc', createRequestContext(s, c))
    await next()
  })
  app.route('/api/rpc', rpcRoutes(s))
  app.route('/', authRoutes(s))
  app.route('/', figmaRoutes(s))
  app.route('/', mediaRoutes(s))
  app.route('/open', openRoutes(s))
  app.all('/api/*', () => {
    throw new ApiError('not_found', 'There is no such address.')
  })
  app.get('*', (c) => (web ? web.serve(c) : c.text(`Open ${config.app.origin}. In development, Vite serves the app.`, 404)))
  return app
}

/** One server, three origins. Each has its own routes, so a page host can't reach the app's API. */
export function createApp(s: Services): Hono<AppEnv> {
  const sites: Record<SiteName, Hono<AppEnv>> = { app: appSite(s), public: publicPages(s), private: privatePages(s) }
  sites.public.onError(errorHandler(s.log))
  sites.private.onError(errorHandler(s.log))
  const app = new Hono<AppEnv>()
  app.onError(errorHandler(s.log))
  app.use('*', async (c, next) => {
    const start = performance.now()
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'no-referrer')
    if (s.config.secureCookies) c.header('Strict-Transport-Security', 'max-age=63072000')
    const quiet = c.req.path === '/healthz' || c.req.path.startsWith('/assets/')
    const level = c.res.status >= 500 ? 'error' : quiet ? 'debug' : 'info'
    s.log[level]('request', { host: c.req.header('host'), method: c.req.method, path: c.req.path, status: c.res.status, ms: Math.round(performance.now() - start), ip: clientIp(s.config, c) })
  })
  /** For the container's own health check, which doesn't know our names. Says nothing but yes or no. */
  app.get('/healthz', (c) => {
    c.header('Cache-Control', 'no-store')
    try {
      s.db.setSetting('meta.healthz', Date.now())
      return c.json({ status: s.disk.isLow() ? 'low_disk' : 'ok' })
    } catch (err) {
      s.log.error('health check failed', { err })
      return c.json({ status: 'unhealthy' }, 503)
    }
  })
  app.all('*', (c) => {
    const site = siteOf(s.config, c.req.header('host'))
    return site ? sites[site].fetch(c.req.raw, c.env) : c.text('Unknown host', 421)
  })
  return app
}
