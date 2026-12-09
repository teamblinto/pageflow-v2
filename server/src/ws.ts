import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { ApiError, WS_PATH, WS_SESSION_ENDED, type Id, type ServerMessage } from '@pageflow/shared'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import type { Actor } from './http/context'
import { forwardedIp, siteOf } from './http/security'
import type { Services } from './services'

const HEARTBEAT_MS = 30_000
/** How long a client gets to say goodbye when the server stops. One that is asleep never does. */
const CLOSE_MS = 1500
const MAX_WATCHED = 50
/** A client this far behind is disconnected. It gets a fresh snapshot when it returns. */
const MAX_BUFFERED = 8 * 1024 * 1024

const threadId = z.string().regex(/^[\w-]{1,80}$/)
const clientMessage = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('watch'), threadId }),
  z.strictObject({ t: z.literal('unwatch'), threadId }),
  z.strictObject({ t: z.literal('ping') }),
])

interface Client {
  ws: WebSocket
  session: string
  userId: Id
  alive: boolean
  watching: Set<Id>
}

function cookie(header: string | undefined, name: string): string | undefined {
  const pair = header?.split(';').find((part) => part.trim().startsWith(`${name}=`))
  return pair?.trim().slice(name.length + 1)
}

/** Live updates on the app host. Needs our Host, our Origin and a session. */
export function attachWebSocket(server: Server, s: Services): { close: () => Promise<void> } {
  const { config, sessions, users, log } = s
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 })
  const clients = new Set<Client>()

  const send = (client: Client, message: ServerMessage) => {
    if (client.ws.readyState !== client.ws.OPEN) return
    if (client.ws.bufferedAmount > MAX_BUFFERED) return client.ws.terminate()
    client.ws.send(JSON.stringify(message))
  }
  const end = (client: Client) => {
    clients.delete(client)
    client.ws.close(WS_SESSION_ENDED, 'Session ended')
  }

  const stopListening = s.bus.on((event) => {
    for (const client of clients) {
      if (event.kind === 'end') {
        if (event.session === client.session || event.userId === client.userId) end(client)
      } else if (event.kind === 'change') {
        if (event.to === null || event.to === client.userId) send(client, { t: 'change', topic: event.topic, id: event.id })
      } else if (client.watching.has(event.threadId)) send(client, event.message)
    }
  })

  function watch(client: Client, id: Id): void {
    if (client.watching.size >= MAX_WATCHED && !client.watching.has(id)) return client.ws.close(1008, 'Too many chats')
    const user = users.find(client.userId)
    if (!user || !sessions.isLive(client.session)) return end(client)
    const actor: Actor = { userId: user.id, role: user.role, name: user.name }
    try {
      const thread = s.threads.snapshot(actor, id)
      client.watching.add(id)
      send(client, { t: 'thread', thread })
    } catch (err) {
      if (!(err instanceof ApiError)) log.error('a chat couldn’t be read', { threadId: id, err })
      send(client, { t: 'gone', threadId: id })
    }
  }

  function connect(ws: WebSocket, session: string, userId: Id): void {
    const client: Client = { ws, session, userId, alive: true, watching: new Set() }
    clients.add(client)
    ws.on('pong', () => (client.alive = true))
    ws.on('close', () => clients.delete(client))
    ws.on('error', () => clients.delete(client))
    ws.on('message', (data: Buffer, binary) => {
      client.alive = true
      let message: z.infer<typeof clientMessage>
      try {
        if (binary) throw new Error('text only')
        message = clientMessage.parse(JSON.parse(data.toString()))
      } catch {
        return ws.close(1008, 'Invalid message')
      }
      if (message.t === 'ping') send(client, { t: 'pong' })
      else if (message.t === 'unwatch') client.watching.delete(message.threadId)
      else watch(client, message.threadId)
    })
  }

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    socket.on('error', () => socket.destroy())
    if (siteOf(config, req.headers.host) !== 'app' || req.url?.split('?')[0] !== WS_PATH) return refuse('404 Not Found')
    if (req.headers.origin !== config.app.origin) return refuse('403 Forbidden')
    const ip = forwardedIp(config, req.socket.remoteAddress, String(req.headers['x-forwarded-for'] ?? ''))
    const session = sessions.validate(cookie(req.headers.cookie, config.cookieName), ip)
    if (!session) return refuse('401 Unauthorized')
    wss.handleUpgrade(req, socket, head, (ws) => connect(ws, session.idHash, session.userId))
  }
  server.on('upgrade', onUpgrade)

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!sessions.isLive(client.session)) end(client)
      else if (!client.alive) {
        clients.delete(client)
        client.ws.terminate()
      } else {
        client.alive = false
        client.ws.ping()
      }
    }
  }, HEARTBEAT_MS).unref()

  return {
    close: () =>
      new Promise((resolve) => {
        clearInterval(heartbeat)
        stopListening()
        server.off('upgrade', onUpgrade)
        for (const client of clients) client.ws.close(1001, 'Restarting')
        clients.clear()
        const late = setTimeout(() => {
          for (const ws of wss.clients) ws.terminate()
        }, CLOSE_MS)
        wss.close(() => {
          clearTimeout(late)
          resolve()
        })
      }),
  }
}
