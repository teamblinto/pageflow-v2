import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Logger } from '../log'
import { errorText, safeEqual } from '../util'
import { PageFailed, Unavailable, type RenderPool } from './chromium'
import { encodeResponse, MAX_REQUEST, readText, renderRequest } from './protocol'

/** `POST /render` for whoever has the token, and `GET /healthz`. */
export function createRenderServer(o: { pool: RenderPool; token: string; log: Logger }): Server {
  const { pool, token, log } = o
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const send = (status: number, body: string) => void res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(body)
    const refuse = (status: number, message: string) => {
      // What hasn't been read of a refused request isn't read at all.
      res.setHeader('Connection', 'close')
      send(status, JSON.stringify({ message }))
    }
    if (req.method === 'GET' && req.url === '/healthz') return (await pool.available()) ? send(200, '{"status":"ok"}') : send(503, '{"status":"unavailable"}')
    if (!safeEqual(req.headers.authorization ?? '', `Bearer ${token}`)) return refuse(401, 'The token is wrong.')
    if (req.method !== 'POST' || req.url !== '/render') return refuse(404, 'There is no such address.')
    const text = Number(req.headers['content-length'] ?? 0) > MAX_REQUEST ? null : await readText(req as AsyncIterable<Uint8Array>, MAX_REQUEST)
    if (text === null) return refuse(413, 'The page is too large.')
    const input = renderRequest.safeParse(parse(text))
    if (!input.success) return refuse(400, 'The request isn’t valid.')
    const start = performance.now()
    try {
      const result = await pool.render(input.data, () => res.destroyed)
      log.debug('rendered', { width: input.data.width, ms: Math.round(performance.now() - start) })
      send(200, encodeResponse(result))
    } catch (e) {
      if (e instanceof PageFailed) return refuse(422, e.message)
      if (e instanceof Unavailable) return refuse(503, e.message)
      throw e
    }
  }
  return createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      log.error('request failed', { reason: errorText(e) })
      if (!res.headersSent) res.writeHead(500)
      res.end()
    })
  })
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
