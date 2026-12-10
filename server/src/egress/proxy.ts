import * as http from 'node:http'
import * as net from 'node:net'
import type { Duplex } from 'node:stream'
import type { Logger } from '../log'
import { randomToken, safeEqual } from '../util'
import { EgressError, normalizeHost, type EgressPolicy } from './policy'
import { resolveTarget, type Resolver, type Target } from './resolve'

const MAX_CONNECTIONS = 64
const IDLE_MS = 10 * 60_000
const CONNECT_MS = 10_000

export interface ProxyOptions {
  policy: EgressPolicy
  log: Logger
  /** 0 picks a free one. */
  port?: number
  resolver?: Resolver | undefined
  /** Tests connect to a server of their own. */
  dial?: (target: Target) => net.Socket
}

/**
 * The only way out for the AI's command line programs. It listens on this machine alone and
 * tunnels TLS to hosts a program is allowed to use. Each program has its own password, so
 * another process here can't use it, and a program can't reach what only another one may.
 * Plain HTTP isn't offered: none of them needs it.
 */
export class EgressProxy {
  #server: http.Server | null = null
  #listening: Promise<number> | null = null
  readonly #sockets = new Set<Duplex>()
  readonly #users = new Map<string, { password: string; hosts: readonly string[] }>()

  constructor(private readonly o: ProxyOptions) {}

  /**
   * An address for `HTTPS_PROXY`, good for these domains and what is below them. Starts
   * listening when it is first needed.
   */
  async urlFor(program: string, hosts: readonly string[]): Promise<string> {
    const password = this.#users.get(program)?.password ?? randomToken()
    this.#users.set(program, { password, hosts })
    this.#listening ??= this.#listen()
    return `http://${program}:${password}@127.0.0.1:${await this.#listening}`
  }
  async stop(): Promise<void> {
    await this.#listening?.catch(() => undefined)
    const server = this.#server
    this.#server = this.#listening = null
    if (!server) return
    const closed = new Promise<void>((resolve) => server.close(() => resolve()))
    for (const socket of this.#sockets) socket.destroy()
    await closed
  }

  #listen(): Promise<number> {
    const server = http.createServer({ headersTimeout: 15_000 }, (_req, res) => res.writeHead(405, { connection: 'close' }).end())
    server.maxConnections = MAX_CONNECTIONS
    server.on('connection', (socket) => this.#track(socket))
    server.on('connect', (req, socket, head) => void this.#connect(req, socket, head))
    server.on('clientError', (_err, socket) => socket.destroy())
    return new Promise((resolve, reject) => {
      server.once('error', (err) => {
        this.#listening = null
        reject(err)
      })
      server.listen(this.o.port ?? 0, '127.0.0.1', () => {
        this.#server = server
        resolve((server.address() as net.AddressInfo).port)
      })
    })
  }
  #track(socket: Duplex): void {
    this.#sockets.add(socket)
    socket.on('close', () => this.#sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    if (socket instanceof net.Socket) socket.setTimeout(IDLE_MS, () => socket.destroy())
  }
  #user(req: http.IncomingMessage): { name: string; hosts: readonly string[] } | null {
    const basic = /^Basic ([\w+/=]+)$/i.exec(req.headers['proxy-authorization'] ?? '')?.[1]
    const [name = '', password = ''] = Buffer.from(basic ?? '', 'base64').toString().split(':')
    const user = this.#users.get(name)
    return user && safeEqual(password, user.password) ? { name, hosts: user.hosts } : null
  }

  async #connect(req: http.IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    const reply = (status: string, headers = '') => void client.end(`HTTP/1.1 ${status}\r\n${headers}Connection: close\r\nContent-Length: 0\r\n\r\n`)
    const user = this.#user(req)
    if (!user) return reply('407 Proxy Authentication Required', 'Proxy-Authenticate: Basic realm="pageflow"\r\n')
    const [, bracketed, plain, port] = /^(?:\[([^\]]+)\]|([^:\s/]+)):(\d{1,5})$/.exec(req.url ?? '') ?? []
    const host = normalizeHost(bracketed ?? plain ?? '')
    try {
      if (port !== '443' || !user.hosts.some((h) => host === h || host.endsWith(`.${h}`))) throw new EgressError('blocked', `${user.name} may not connect to this host.`)
      const target = await resolveTarget(host, 443, this.o)
      const upstream = this.o.dial?.(target) ?? net.connect({ host: target.address, port: target.port })
      this.#track(upstream)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => upstream.destroy(), CONNECT_MS)
        upstream.once('connect', () => {
          clearTimeout(timer)
          resolve()
        })
        upstream.once('close', () => {
          clearTimeout(timer)
          reject(new EgressError('connect_failed', `${host} couldn’t be reached.`))
        })
        client.once('close', () => upstream.destroy())
      })
      this.o.log.debug('egress allowed', { program: user.name, host })
      upstream.on('close', () => client.destroy())
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      upstream.pipe(client).pipe(upstream)
    } catch (err) {
      const refused = err instanceof EgressError && err.reason === 'blocked'
      this.o.log.warn(refused ? 'egress refused' : 'egress failed', { program: user.name, host, port, err })
      reply(refused ? '403 Forbidden' : '502 Bad Gateway')
    }
  }
}
