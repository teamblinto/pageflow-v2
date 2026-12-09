import type { Context } from 'hono'
import type { AppEnv } from '../http/context'
import type { Services } from '../services'
import type { PublishedCopy } from './publications'

/** On everything that contains template code. */
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'X-DNS-Prefetch-Control': 'off',
  'Permissions-Policy': 'accelerometer=(), bluetooth=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), serial=(), usb=()',
}
/** Signed addresses: for this one browser, for now. */
export const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' }

/** What no page may do, wherever it is shown. */
const CLOSED = ["default-src 'none'", "connect-src 'none'", "worker-src 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "webrtc 'block'", 'font-src data:']

/** A preview is one document with its code inside. `media` is the full address of its images. */
export const previewHeaders = (o: { media: string; frameAncestors: string }) => ({
  ...PAGE_HEADERS,
  ...PRIVATE_HEADERS,
  'Content-Security-Policy': ['sandbox allow-scripts', ...CLOSED, "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", `img-src data: blob: ${o.media}`, "form-action 'none'", `frame-ancestors ${o.frameAncestors}`].join('; '),
})

/**
 * A published page, with its files under `base`. The address is written out because a
 * sandboxed document has no origin of its own, so `'self'` would match nothing.
 */
export function publishedPolicy(copy: PublishedCopy, base: string, sandboxed: boolean): string {
  return [
    ...(sandboxed ? ['sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox'] : []),
    ...CLOSED,
    ['script-src', `${base}script.js`, ...copy.inlineScripts].join(' '),
    `style-src 'unsafe-inline' ${base}styles.css`,
    `img-src data: blob: ${base}media/`,
    // The sandbox of a private page has no forms at all.
    `form-action ${(!sandboxed && copy.formTargets.join(' ')) || "'none'"}`,
    "frame-ancestors 'none'",
  ].join('; ')
}
export const publishedHeaders = (copy: PublishedCopy, base: string, sandboxed: boolean) => ({ ...PAGE_HEADERS, 'Content-Security-Policy': publishedPolicy(copy, base, sandboxed) })

const matches = (header: string | undefined, etag: string) => header !== undefined && header.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag || tag.trim() === '*')
type Body = string | Uint8Array<ArrayBuffer>
/** Browsers ask again every time and get the body only when it changed. `body` isn't read otherwise. */
export async function revalidated(c: Context<AppEnv>, etag: string, headers: Record<string, string>, body: () => Body | Promise<Body>): Promise<Response> {
  const all = { ...headers, 'Cache-Control': 'no-cache', ETag: etag }
  return matches(c.req.header('if-none-match'), etag) ? c.body(null, 304, all) : c.body(await body(), 200, all)
}

export const CODE_TYPES = { 'styles.css': 'text/css; charset=utf-8', 'script.js': 'text/javascript; charset=utf-8' } as const
export type CodeFile = keyof typeof CODE_TYPES
export const codeOf = (copy: PublishedCopy, file: CodeFile): string => (file === 'styles.css' ? copy.css : copy.js)

/** An image that belongs to the page being shown. The policy keeps an SVG opened by itself from doing anything. */
export function pageImage(s: Services, name: string, allowed: ReadonlySet<string>): { headers: Record<string, string>; read: () => Promise<Uint8Array<ArrayBuffer>> } | null {
  const file = allowed.has(name) ? s.media.find(name) : null
  if (!file?.mime.startsWith('image/')) return null
  return {
    headers: { 'Content-Type': file.mime, 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" },
    read: async () => new Uint8Array(await s.media.read(name)),
  }
}

const STYLE = `:root{color-scheme:light dark}body{margin:0;min-height:100dvh;display:grid;place-items:center;font:1rem/1.5 system-ui,sans-serif;color:light-dark(#191918,#f3f3f1);background:light-dark(#fff,#191918)}main{max-width:30rem;padding:1.5rem;text-align:center}h1{margin:0 0 .75rem;font-size:1.375rem;line-height:1.3}p{margin:0;color:light-dark(#55554f,#b5b5ae)}.member{margin-top:2rem;font-size:.875rem}a{color:inherit;text-underline-offset:.2em}`
const unavailableHtml = (link: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page not available</title><style>${STYLE}</style></head><body><main><h1>This page isn’t available</h1><p>The link may be wrong, or the page may no longer be shared. If someone sent you a link, open that link again or ask for a new one.</p>${link}</main></body></html>`

/** The same words, status and headers for missing, private, unpublished, deleted and expired, so a visitor learns nothing. */
export function unavailable(c: Context<AppEnv>, o: { link?: { href: string; text: string }; frameAncestors?: string } = {}): Response {
  // `href` is made of checked parts only.
  const link = o.link ? `<p class="member"><a href="${o.link.href}">${o.link.text}</a></p>` : ''
  return c.body(unavailableHtml(link), 404, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors ${o.frameAncestors ?? "'none'"}`,
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
  })
}
