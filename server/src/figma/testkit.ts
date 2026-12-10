import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { text } from 'node:stream/consumers'
import { call, type TestContext } from '../../test/helpers'
import type { Actor } from '../http/context'
import type { Figma } from '.'
import type { FigmaResult } from './result'

/** Only for tests: Figma's sign-in and MCP server on this computer. It is as strict as the real one should be. */

type Answer = { status?: number; body?: unknown }
interface Grant {
  account: string
  clientId: string
  resource: string | null
}
export interface FakeFigma {
  url: string
  origin: string
  /** Every request, with what was in its body. */
  requests: { path: string; method: string; headers: IncomingMessage['headers']; body: string }[]
  /** Tools that were called, in order. */
  calls: { name: string; args: Record<string, unknown>; account: string }[]
  /** Changes to the metadata. */
  metadata: Record<string, unknown>
  /** Replaces the answer of an address. Null goes on as usual. */
  intercept: (path: string, body: string) => Answer | null | Promise<Answer | null>
  /** Replaces the result of a tool. */
  result: (name: string, args: Record<string, unknown>) => unknown
  tools: { name: string; inputSchema: object; annotations?: object }[]
  access: Map<string, Grant>
  refresh: Map<string, Grant>
  revoked: string[]
  /** What Figma's page does when the member agrees: the address they are sent back to. */
  allow: (authorizeUrl: string, account?: string) => URL
  close: () => Promise<void>
}

const tool = (name: string, annotations: object) => ({ name, inputSchema: { type: 'object', properties: {} }, annotations })

export async function startFakeFigma(): Promise<FakeFigma> {
  let count = 0
  const clients = new Map<string, string>()
  const codes = new Map<string, Grant & { challenge: string; redirect: string }>()
  const server = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url!, fake.origin).pathname
      const body = await text(req)
      fake.requests.push({ path, method: req.method!, headers: req.headers, body })
      const answer = (await fake.intercept(path, body)) ?? route(path, req, body)
      const raw = Buffer.isBuffer(answer.body)
      res.writeHead(answer.status ?? 200, { 'content-type': raw ? 'image/png' : 'application/json', ...(answer.status === 302 ? { location: 'https://evil.test/' } : {}) })
      res.end(raw ? (answer.body as Buffer) : answer.body === undefined ? undefined : JSON.stringify(answer.body))
    })()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  function grant(g: Grant) {
    const [access, refresh] = [`access-token-${++count}`, `refresh-token-${count}`]
    fake.access.set(access, g)
    fake.refresh.set(refresh, g)
    return { body: { access_token: access, refresh_token: refresh, token_type: 'bearer', expires_in: 3600 } }
  }
  function clientOf(req: IncomingMessage, form: URLSearchParams): string | null {
    const [id, secret] = req.headers.authorization?.startsWith('Basic ') ? Buffer.from(req.headers.authorization.slice(6), 'base64').toString().split(':') : [form.get('client_id'), form.get('client_secret')]
    return id && secret && clients.get(id) === secret ? id : null
  }
  function token(req: IncomingMessage, form: URLSearchParams): Answer {
    const clientId = clientOf(req, form)
    if (!clientId) return { status: 401, body: { error: 'invalid_client', error_description: `unknown secret ${form.get('client_secret')}` } }
    const resource = form.get('resource')
    const wrong = { status: 400, body: { error: 'invalid_grant', error_description: `bad ${form.get('refresh_token') ?? form.get('code')}` } }
    if (form.get('grant_type') === 'refresh_token') {
      const old = fake.refresh.get(form.get('refresh_token')!)
      if (!old || old.clientId !== clientId || resource !== fake.url) return wrong
      // Each refresh token works once.
      fake.refresh.delete(form.get('refresh_token')!)
      return grant(old)
    }
    const code = codes.get(form.get('code')!)
    codes.delete(form.get('code')!)
    const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
    if (!code || code.clientId !== clientId || code.challenge !== challenge || code.redirect !== form.get('redirect_uri') || resource !== code.resource) return wrong
    return grant(code)
  }
  function mcp(req: IncomingMessage, body: string): Answer {
    const bearer = req.headers.authorization?.replace('Bearer ', '') ?? ''
    const who = fake.access.get(bearer)
    if (!who) return { status: 401, body: { error: `bad ${bearer}` } }
    if (req.method !== 'POST') return { status: 405 }
    const { id, method, params } = JSON.parse(body) as { id?: number; method: string; params: { name: string; arguments: Record<string, unknown>; protocolVersion: string } }
    if (id === undefined) return { status: 202 }
    const reply = (result: unknown) => ({ body: { jsonrpc: '2.0', id, result } })
    if (method === 'initialize') return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Figma', version: '1' } })
    if (method === 'tools/list') return reply({ tools: fake.tools })
    if (method !== 'tools/call') return { body: { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } } }
    if (params.name === 'whoami') return reply({ content: [{ type: 'text', text: JSON.stringify({ whoami: { email: who.account, handle: 'Someone' } }) }] })
    fake.calls.push({ name: params.name, args: params.arguments, account: who.account })
    return reply(fake.result(params.name, params.arguments))
  }
  function route(path: string, req: IncomingMessage, body: string): Answer {
    if (path === '/.well-known/oauth-protected-resource/mcp') return { body: { resource: fake.url, authorization_servers: [origin], scopes_supported: ['mcp:connect'] } }
    if (path === '/.well-known/oauth-authorization-server')
      return {
        body: {
          issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`, revocation_endpoint: `${origin}/revoke`,
          response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'], authorization_response_iss_parameter_supported: true, ...fake.metadata,
        },
      }
    if (path === '/register') {
      const id = `registered-${++count}`
      clients.set(id, `registered-secret-${count}`)
      return { status: 201, body: { ...(JSON.parse(body) as object), client_id: id, client_secret: clients.get(id) } }
    }
    const form = new URLSearchParams(body)
    if (path === '/token') return token(req, form)
    if (path === '/revoke') {
      if (!clientOf(req, form)) return { status: 401 }
      fake.revoked.push(form.get('token')!)
      fake.access.delete(form.get('token')!)
      fake.refresh.delete(form.get('token')!)
      return {}
    }
    return path === '/mcp' ? mcp(req, body) : { status: 404 }
  }

  const fake: FakeFigma = {
    origin, url: `${origin}/mcp`, requests: [], calls: [], metadata: {}, revoked: [],
    access: new Map(), refresh: new Map(),
    intercept: () => null,
    result: (name) => ({ content: [{ type: 'text', text: `${name} says hello` }] }),
    tools: [
      ...['whoami', 'get_design_context', 'get_metadata', 'get_screenshot', 'get_variable_defs', 'get_comments'].map((name) => tool(name, { readOnlyHint: true })),
      tool('use_figma', { readOnlyHint: false, destructiveHint: true }),
    ],
    allow(authorizeUrl, account = 'designer@figma.test') {
      const q = new URL(authorizeUrl).searchParams
      const code = `code-${++count}`
      codes.set(code, { account, clientId: q.get('client_id')!, resource: q.get('resource'), challenge: q.get('code_challenge')!, redirect: q.get('redirect_uri')! })
      const back = new URL(q.get('redirect_uri')!)
      back.search = new URLSearchParams({ code, state: q.get('state')!, iss: origin }).toString()
      return back
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
  return fake
}

/** A member who allows access in Figma and pastes the address they end up at. */
export async function connectFigma(t: TestContext, fake: FakeFigma, as: Actor, account?: string): Promise<void> {
  const { url } = await call(t, as, 'figma.connect')
  await call(t, as, 'figma.complete', fake.allow(url, account).href)
}

interface StubFigma {
  connected: Set<string>
  expired: Set<string>
  calls: { userId: string; tool: string; args: Record<string, unknown> }[]
  result: (tool: string) => Partial<FigmaResult>
  figma: Figma
}
/** Figma without Claude Code, for tests about who may read what. */
export function stubFigma(): StubFigma {
  const off = () => Promise.reject(new Error('This Figma can’t do that.'))
  const stub: StubFigma = {
    connected: new Set(),
    expired: new Set(),
    calls: [],
    result: () => ({ text: 'A design' }),
    figma: {
      get: off, connect: off, complete: off, cancel: () => undefined,
      disconnect: ({ userId }) => void stub.connected.delete(userId),
      forget: (userId) => void stub.connected.delete(userId),
      isConnected: (userId) => stub.connected.has(userId),
      isExpired: (userId) => stub.expired.has(userId),
      read: (userId, tool, args) => {
        stub.calls.push({ userId, tool, args })
        return Promise.resolve({ text: '', images: [], isError: false, ...stub.result(tool) })
      },
    },
  }
  return stub
}
