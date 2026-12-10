import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { createAdaptorServer } from '@hono/node-server'
import { Hono } from 'hono'
import type { Logger } from '../log'
import type { Mailer } from '../services'
import { errorText } from '../util'
import { escapeHtml } from './templates'

export interface InboxMessage {
  id: string
  at: string
  to: string
  subject: string
  text: string
  html: string
}

const KEEP = 200
/** Time first, so names sort by age. */
const ID = /^\d{13}-[\w-]{12}$/
/** Any port, because Docker can publish another one. Any other name would let a website reach this through DNS rebinding. */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/i
const CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

/** Where emails go without an SMTP server: files, and a small website for this machine only. */
export class Inbox {
  readonly app: Hono
  #server: Server | null = null
  #last = 0
  constructor(private readonly o: { dir: string; host: string; port: number; log: Logger }) {
    this.app = this.#routes()
  }

  async save(mail: Parameters<Mailer['send']>[0]): Promise<void> {
    const { dir } = this.o
    // Never the same moment twice, so the order is always right.
    this.#last = Math.max(Date.now(), this.#last + 1)
    const id = `${this.#last}-${randomBytes(9).toString('base64url')}`
    const message: InboxMessage = { id, at: new Date(this.#last).toISOString(), to: mail.to, subject: mail.subject, text: mail.text, html: mail.html }
    await mkdir(dir, { recursive: true, mode: 0o700 })
    // Written beside its final name, so the list never sees half a message. The links inside are secrets.
    const temporary = join(dir, `${id}.tmp`)
    await writeFile(temporary, JSON.stringify(message), { mode: 0o600 })
    await rename(temporary, join(dir, `${id}.json`))
    for (const old of (await this.#ids()).slice(KEEP)) await rm(join(dir, `${old}.json`), { force: true })
  }

  /** The newest first. */
  async list(): Promise<InboxMessage[]> {
    const messages = await Promise.all((await this.#ids()).slice(0, KEEP).map((id) => this.find(id)))
    return messages.filter((m) => m !== null)
  }
  async find(id: string): Promise<InboxMessage | null> {
    if (!ID.test(id)) return null
    try {
      return JSON.parse(await readFile(join(this.o.dir, `${id}.json`), 'utf8')) as InboxMessage
    } catch (e) {
      // Another email may have pushed it out.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }
  async #ids(): Promise<string[]> {
    const names = await readdir(this.o.dir).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    return names.flatMap((name) => (name.endsWith('.json') && ID.test(name.slice(0, -5)) ? [name.slice(0, -5)] : [])).sort().reverse()
  }

  /** The app works without this page, so a busy port is only worth a warning. */
  async start(): Promise<void> {
    const { host, port, log } = this.o
    const server = createAdaptorServer({ fetch: this.app.fetch }) as Server
    try {
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(port, host, resolve))
    } catch (e) {
      const busy = (e as NodeJS.ErrnoException).code === 'EADDRINUSE'
      log.warn(`the email inbox isn’t available: ${busy ? `port ${port} is in use. Set PAGEFLOW_INBOX_PORT to another one` : errorText(e)}. Emails are still saved as files`, { dir: this.o.dir })
      return
    }
    this.#server = server
    log.info('no SMTP server is set, so emails stay in the local inbox', { inbox: `http://localhost:${this.port}` })
  }
  /** Null while it isn't listening. */
  get port(): number | null {
    return (this.#server?.address() as AddressInfo | null | undefined)?.port ?? null
  }
  async stop(): Promise<void> {
    const server = this.#server
    this.#server = null
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }

  #routes(): Hono {
    const app = new Hono()
    app.onError((err, c) => {
      this.o.log.error('the email inbox failed', { err })
      return c.text('The inbox couldn’t be read.', 500)
    })
    app.use('*', async (c, next) => {
      if (!LOCAL_HOST.test(c.req.header('host') ?? '')) return c.text('Open this inbox on localhost.', 421)
      await next()
      c.header('Content-Security-Policy', CSP)
      c.header('Cache-Control', 'no-store')
      c.header('Referrer-Policy', 'no-referrer')
      c.header('X-Content-Type-Options', 'nosniff')
      c.header('Cross-Origin-Resource-Policy', 'same-origin')
    })
    app.get('/', async (c) => c.html(listPage(await this.list())))
    app.get('/messages/:id', async (c) => {
      const message = await this.find(c.req.param('id'))
      return message ? c.html(messagePage(message)) : c.text('This message doesn’t exist any more.', 404)
    })
    app.get('/api/messages', async (c) => c.json(await this.list()))
    return app
  }
}

const STYLE = `:root{color-scheme:light dark}body{max-width:760px;margin:0 auto;padding:32px 16px;font:16px/1.5 system-ui,sans-serif}
h1{font-size:1.5rem;overflow-wrap:anywhere}ul{list-style:none;padding:0}li{border-top:1px solid #8884}li a{display:block;padding:12px 0;text-decoration:none;color:inherit;overflow-wrap:anywhere}
li a:hover strong{text-decoration:underline}small{display:block;opacity:.75}iframe{width:100%;height:420px;border:1px solid #8884;border-radius:8px;background:#fff}pre{white-space:pre-wrap;overflow-wrap:anywhere}`

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`
const details = (m: InboxMessage) => `To ${escapeHtml(m.to)}, <time datetime="${escapeHtml(m.at)}">${escapeHtml(m.at.slice(0, 19).replace('T', ' '))} UTC</time>`

const listPage = (messages: InboxMessage[]) =>
  page(
    'Pageflow inbox',
    `<h1>Pageflow inbox</h1><p>Emails stay here until an SMTP server is set up.</p>${
      messages.length === 0 ? '<p>No emails yet.</p>' : `<ul>${messages.map((m) => `<li><a href="/messages/${escapeHtml(m.id)}"><strong>${escapeHtml(m.subject)}</strong><small>${details(m)}</small></a></li>`).join('')}</ul>`
    }`,
  )

/** The message runs no scripts and has no origin. Its links open in a new tab, because the app refuses to be framed. */
const messagePage = (m: InboxMessage) =>
  page(
    m.subject,
    `<p><a href="/">All emails</a></p><h1>${escapeHtml(m.subject)}</h1><p>${details(m)}</p>
<iframe title="Message" sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc="${escapeHtml(`<base target="_blank">${m.html}`)}"></iframe>
<h2>Plain text</h2><pre>${escapeHtml(m.text)}</pre>`,
  )
