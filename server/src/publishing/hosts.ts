import { Hono } from 'hono'
import type { Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import type { AppEnv } from '../http/context'
import { previewPages } from '../preview/pages'
import type { Services } from '../services'
import { PageLinks, SLUG } from './links'
import { publicationBase, Publications } from './publications'
import { CODE_TYPES, codeOf, pageImage, previewHeaders, PRIVATE_HEADERS, publishedHeaders, revalidated, unavailable, type CodeFile } from './responses'
import { expiredSlug, SignedPages } from './signed'

const CODE = ':file{styles\\.css|script\\.js}'
/** Never a permanent redirect: links can change back, and browsers would remember it. */
const go = (c: Context<AppEnv>, to: string, cache = 'no-store') => c.body(null, 302, { Location: to, 'Cache-Control': cache })

/** Everything on the public page host. It sets no cookies and knows no private pages. */
export function publicPages(s: Services): Hono<AppEnv> {
  const { origin } = s.config.public
  const links = new PageLinks(s)
  const publications = new Publications(s)
  const app = new Hono<AppEnv>({ strict: false })

  // Pages that ask not to be listed say so themselves, which a crawler must be able to read.
  app.get('/robots.txt', (c) => revalidated(c, '"robots"', { 'Content-Type': 'text/plain; charset=utf-8' }, () => 'User-agent: *\nAllow: /\n'))
  app.get(`/_p/:id/${CODE}`, (c) => {
    const id = c.req.param('id')
    const file = c.req.param('file') as CodeFile
    if (!links.isPublic(id)) return unavailable(c)
    return revalidated(c, `"${id}-${file}"`, { 'Content-Type': CODE_TYPES[file] }, () => codeOf(publications.get(id), file))
  })
  app.get('/_p/:id/media/:name', (c) => {
    const { id, name } = c.req.param()
    const image = links.isPublic(id) ? pageImage(s, name, publications.get(id).media) : null
    return image ? revalidated(c, `"${name}"`, image.headers, image.read) : unavailable(c)
  })
  app.get('/:slug', (c) => {
    const slug = c.req.param('slug')
    const page = links.live(slug)
    if (page?.visibility !== 'public') return unavailable(c)
    if (page.slug !== slug) return go(c, links.url(page) + new URL(c.req.url).search, 'no-cache')
    const copy = publications.get(page.publicationId)
    const headers = { ...publishedHeaders(copy, origin + publicationBase(copy.id), false), ...(page.noindex ? { 'X-Robots-Tag': 'noindex' } : {}) }
    // A 304 can't take back a header, so listing and not listing are two versions.
    return revalidated(c, `"${copy.id}${page.noindex ? '-noindex' : ''}"`, headers, () => copy.html)
  })
  app.all('*', (c) => unavailable(c))
  return app
}

/**
 * Everything on the private page host: signed addresses in a sandbox, for previews and private
 * pages. The only cookie is a guest's own share link, so that a page can be loaded again after
 * its address has expired. Pages can't read it: it is HttpOnly and they have no origin.
 */
export function privatePages(s: Services): Hono<AppEnv> {
  const { private: site, app: appSite } = s.config
  const links = new PageLinks(s)
  const publications = new Publications(s)
  const signed = new SignedPages(s, links)
  const previews = previewPages(s)
  const app = new Hono<AppEnv>({ strict: false })
  const shareCookie = `${s.config.secureCookies ? '__Secure-' : ''}pageflow-share`
  // The app may frame this one, so a preview that has expired shows words instead of a browser error.
  const refuse = (c: Context<AppEnv>) => unavailable(c, { frameAncestors: appSite.origin })
  // Scripts of type module and images with `crossorigin` need this in a document without an origin.
  const fileHeaders = { ...PRIVATE_HEADERS, 'Access-Control-Allow-Origin': '*' }

  app.get('/robots.txt', (c) => c.body('User-agent: *\nDisallow: /\n', 200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' }))
  app.get('/_v/:token', (c) => {
    const token = c.req.param('token')
    const preview = previews.open(token)
    if (preview) return c.body(preview.html(), 200, previewHeaders({ media: `${site.origin}/_v/${token}/media/`, frameAncestors: appSite.origin }))
    const opened = signed.open(token)
    if (!opened) {
      const slug = s.signer.verify('page', token) ? null : expiredSlug(token)
      return slug ? go(c, `${site.origin}/${slug}`) : refuse(c)
    }
    if (!opened.current) return go(c, opened.page.visibility === 'public' ? links.url(opened.page) : opened.renew())
    const copy = publications.get(opened.page.publicationId)
    const base = `/_v/${token}/`
    return c.body(copy.html.replaceAll(publicationBase(copy.id), base), 200, { ...publishedHeaders(copy, site.origin + base, true), ...PRIVATE_HEADERS })
  })
  const published = (token: string) => {
    const opened = signed.open(token)
    return opened?.current ? publications.get(opened.page.publicationId) : null
  }
  app.get(`/_v/:token/${CODE}`, (c) => {
    const file = c.req.param('file') as CodeFile
    const copy = published(c.req.param('token'))
    return copy ? c.body(codeOf(copy, file), 200, { 'Content-Type': CODE_TYPES[file], ...fileHeaders }) : refuse(c)
  })
  app.get('/_v/:token/media/:name', async (c) => {
    const { token, name } = c.req.param()
    const page = previews.open(token) ?? published(token)
    const image = page && pageImage(s, name, page.media)
    return image ? c.body(await image.read(), 200, { ...image.headers, ...fileHeaders }) : refuse(c)
  })
  app.get('/:slug', (c) => {
    const slug = c.req.param('slug')
    if (!SLUG.test(slug)) return refuse(c)
    const page = links.live(slug)
    if (page?.visibility === 'public') return go(c, links.url(page))
    for (const token of page ? [c.req.query('share'), getCookie(c, shareCookie)] : []) {
      const share = token ? links.shareByToken(token) : null
      if (!token || !page || share?.project_id !== page.projectId) continue
      // Under the page's current link, which is where its signed address leads back to.
      setCookie(c, shareCookie, token, { path: `/${page.slug}`, secure: s.config.secureCookies, httpOnly: true, sameSite: 'Lax', expires: new Date(share.expires_at) })
      return go(c, signed.url(page, { share: share.id }, Date.parse(share.expires_at) - Date.now()))
    }
    // Only the app knows who is signed in. Missing pages go the same way, so this says nothing.
    return go(c, `${appSite.origin}/open/${slug}`)
  })
  app.all('*', refuse)
  return app
}

/** App host, /open/:slug: checks the session and forwards members to a signed private page. */
export function openRoutes(s: Services): Hono<AppEnv> {
  const links = new PageLinks(s)
  const signed = new SignedPages(s, links)
  const open = (c: Context<AppEnv>) => {
    const slug = c.req.param('slug') ?? ''
    const actor = c.get('rc').maybeActor
    const page = links.live(slug)
    if (page?.visibility === 'public') return go(c, links.url(page))
    if (page && actor) return go(c, signed.url(page, { user: actor.userId }))
    if (actor) return unavailable(c, { link: { href: '/', text: 'Go to your projects' } })
    const next = SLUG.test(slug) ? `?next=${encodeURIComponent(`/open/${slug}`)}` : ''
    return unavailable(c, { link: { href: `/sign-in${next}`, text: 'Workspace member? Sign in' } })
  }
  return new Hono<AppEnv>().get('/:slug', open).get('/:slug/', open)
}
