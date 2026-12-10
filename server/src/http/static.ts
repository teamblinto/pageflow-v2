import { readFileSync, statSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import type { Context } from 'hono'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

/** The built web app. Paths that aren't a file get `index.html`, because the browser does the routing. */
export class StaticFiles {
  readonly #root: string
  constructor(root: string) {
    this.#root = resolve(root)
  }
  #find(path: string): string | null {
    let name: string
    try {
      name = decodeURIComponent(path)
    } catch {
      return null
    }
    if (name.includes('\0') || name.split(/[\\/]/).some((part) => part.startsWith('.'))) return null
    const file = resolve(join(this.#root, name))
    if (!file.startsWith(this.#root + sep)) return null
    return statSync(file, { throwIfNoEntry: false })?.isFile() ? file : null
  }
  serve(c: Context): Response {
    const { path } = c.req
    const file = this.#find(path)
    if (!file && extname(path)) return c.text('Not found', 404)
    const found = file ?? join(this.#root, 'index.html')
    const hashed = path.startsWith('/assets/')
    return c.body(readFileSync(found), 200, {
      'Content-Type': TYPES[extname(found)] ?? 'application/octet-stream',
      'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
  }
}
