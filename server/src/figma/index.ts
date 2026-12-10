import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { discoverOAuthServerInfo, exchangeAuthorization, refreshAuthorization, registerClient, startAuthorization } from '@modelcontextprotocol/sdk/client/auth.js'
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { InvalidClientError, InvalidGrantError, UnauthorizedClientError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { AuthorizationServerMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { ApiError, type FigmaConnection, type Id } from '@pageflow/shared'
import { invalid } from '../http/errors'
import type { Api, Services } from '../services'
import { MINUTE, nowIso, randomToken, safeEqual } from '../util'
import { createFigmaClient, reason, type FigmaResult, type FigmaTool } from './client'

/**
 * Each member's own Figma account, through Figma's MCP server. The login is a file that only the
 * server can read, beside the AI logins: never in the database, a backup, a log or a conversation.
 */

export const FIGMA_CALLBACK = '/api/figma/callback'
export const FLOW_MS = 10 * MINUTE
/** A token is renewed this long before it ends. */
const EARLY_MS = MINUTE

/** `?figma=` on the settings page. */
export type FigmaOutcome = 'connected' | 'cancelled' | 'expired' | 'failed'

export interface Figma extends Api<'figma'> {
  /** The sign-in this member started, from now on tied to one session. Null when there is none. */
  begin: (userId: Id, session: string) => { url: string; state: string } | null
  /** The way back from Figma. `state` comes from the browser's cookie, `query` from the address. */
  finish: (userId: Id, session: string, state: string, query: Record<string, string>) => Promise<FigmaOutcome>
  isConnected: (userId: Id) => boolean
  /** One of Figma's reading tools, as this member. Throws an `ApiError` that says what to do. */
  read: (userId: Id, tool: FigmaTool, args: Record<string, unknown>, signal: AbortSignal) => Promise<FigmaResult>
  /** Deletes the login of someone who isn't a member any more. */
  forget: (userId: Id) => void
}

interface OAuthClient {
  client_id: string
  client_secret?: string
  token_endpoint_auth_method?: string
}
type Server = AuthorizationServerMetadata & {
  revocation_endpoint?: string
  revocation_endpoint_auth_methods_supported?: string[]
  /** RFC 9207. */
  authorization_response_iss_parameter_supported?: boolean
}
interface Tokens {
  access: string
  refresh: string | null
  /** Milliseconds. Null when Figma didn't say. */
  expiresAt: number | null
}
/** The file. */
interface Login {
  account: string | null
  connectedAt: string
  expired: boolean
  /** Null: the workspace's app, from the settings. */
  client: OAuthClient | null
  server: Server
  tokens: Tokens
}
/** Only in memory, because it can contain a secret. After a restart the member starts again. */
interface Flow {
  state: string
  url: string
  verifier: string
  client: OAuthClient | null
  server: Server
  session: string | null
  used: boolean
}

const NOT_APPROVED = 'Figma only lets in apps it has approved, and it hasn’t approved this one. If you have an approved Figma app, enter its client ID and secret. Otherwise the owner can ask Figma for access.'
const problem = {
  disconnected: () => new ApiError('forbidden', 'Figma isn’t connected. The member can connect it in Settings → Connections.'),
  expired: () => new ApiError('expired', 'The Figma connection has expired. The member can reconnect it in Settings → Connections.'),
  limit: () => new ApiError('rate_limited', 'Figma’s limit for this account is reached. It depends on the member’s Figma plan and seat. Try again later.'),
  access: () => new ApiError('forbidden', 'Figma didn’t allow this. The member’s Figma account may not be able to open the file, or the file or frame doesn’t exist.'),
  unreachable: () => new ApiError('network', 'Figma can’t be reached right now. Try again in a moment.'),
}
const LIMIT = /rate.?limit|too many requests|limit (?:was |has been )?(?:reached|exceeded)|(?:reached|exceeded|hit) .{0,60}limit/i
const NO_ACCESS = /\b(?:403|404)\b|permission|forbidden|not found|(?:no|have|without|denied) access|access denied|could(?: not|n.t) be accessed/i

const toTokens = (t: OAuthTokens): Tokens => ({ access: t.access_token, refresh: t.refresh_token ?? null, expiresAt: t.expires_in === undefined ? null : Date.now() + t.expires_in * 1000 })
const sameUrl = (a: string | undefined, b: string | URL) => a !== undefined && URL.parse(a)?.href === URL.parse(b)?.href
const isRefusedLogin = (e: unknown) => e instanceof StreamableHTTPError && e.code === 401

/** `url` is only for tests, which bring their own Figma. */
export function createFigma(s: Services, { url = 'https://mcp.figma.com/mcp' } = {}): Figma {
  const { config, log, bus, audit } = s
  const figma = createFigmaClient({ url, version: config.version })
  const dir = join(config.homeDir, 'figma')
  const redirectUrl = config.app.origin + FIGMA_CALLBACK
  /** The object stands for the connection: after a wait, another one here means that it was replaced or removed. */
  const logins = new Map<Id, Login | null>()
  const flows = new Map<Id, Flow>()
  const refreshing = new WeakMap<Login, Promise<string>>()

  // ── The file ──────────────────────────────────────────────────────────────

  const fileOf = (userId: Id) => join(dir, `${userId}.json`)
  function load(userId: Id): Login | null {
    const known = logins.get(userId)
    if (known !== undefined) return known
    let login: Login | null = null
    try {
      login = JSON.parse(readFileSync(fileOf(userId), 'utf8')) as Login
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('a Figma login can’t be read', { userId })
    }
    logins.set(userId, login)
    return login
  }
  function save(userId: Id, login: Login): void {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(`${fileOf(userId)}.new`, JSON.stringify(login), { mode: 0o600 })
    renameSync(`${fileOf(userId)}.new`, fileOf(userId))
    logins.set(userId, login)
    bus.change('figma', null, userId)
  }
  /** Also ends a sign-in or a refresh that is on its way: neither finds its object here any more. */
  function remove(userId: Id): Login | null {
    const login = load(userId)
    flows.delete(userId)
    logins.set(userId, null)
    for (const file of [fileOf(userId), `${fileOf(userId)}.new`]) rmSync(file, { force: true })
    bus.change('figma', null, userId)
    // Nobody waits for this. Figma may be slow or away, and here the login is gone already.
    if (login && !login.expired) void revoke(login, login.tokens)
    return login
  }

  // ── OAuth ─────────────────────────────────────────────────────────────────

  const clientOf = (client: OAuthClient | null): OAuthClient | null => client ?? (config.figma && { client_id: config.figma.clientId, client_secret: config.figma.clientSecret })

  async function discover(): Promise<{ server: Server; scope: string | undefined }> {
    const { authorizationServerUrl, authorizationServerMetadata: server, resourceMetadata } = await discoverOAuthServerInfo(figma.endpoint, { fetchFn: figma.oauthFetch() })
    // Otherwise one server could get the codes and tokens that are meant for another.
    if (!server || !sameUrl(resourceMetadata?.resource, figma.endpoint) || !sameUrl(server.issuer, authorizationServerUrl) || !figma.allowed(server.authorization_endpoint)) throw new TypeError('Figma’s metadata doesn’t fit together.')
    return { server, scope: (resourceMetadata?.scopes_supported ?? server.scopes_supported)?.join(' ') }
  }

  async function register(server: Server, scope: string | undefined): Promise<OAuthClient> {
    if (!server.registration_endpoint) throw new ApiError('forbidden', NOT_APPROVED)
    const methods = server.token_endpoint_auth_methods_supported ?? ['client_secret_basic']
    const send = figma.oauthFetch()
    const made = await registerClient(server.issuer, {
      metadata: server,
      ...(scope ? { scope } : {}),
      clientMetadata: {
        client_name: 'Pageflow',
        redirect_uris: [redirectUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: ['client_secret_basic', 'client_secret_post'].find((m) => methods.includes(m)) ?? 'none',
      },
      fetchFn: async (to, init) => {
        const res = await send(to, init)
        if (res.status !== 401 && res.status !== 403) return res
        await res.body?.cancel()
        throw new ApiError('forbidden', NOT_APPROVED)
      },
    })
    return { client_id: made.client_id, ...(made.client_secret ? { client_secret: made.client_secret } : {}), ...(made.token_endpoint_auth_method ? { token_endpoint_auth_method: made.token_endpoint_auth_method } : {}) }
  }

  /** Never throws. When it fails, the tokens still end by themselves. */
  async function revoke(login: Pick<Login, 'client' | 'server'>, tokens: Tokens): Promise<void> {
    const client = clientOf(login.client)
    const { revocation_endpoint: to, revocation_endpoint_auth_methods_supported: methods, token_endpoint_auth_methods_supported: tokenMethods } = login.server
    if (!client || !to) return
    const { client_id: id, client_secret: secret } = client
    const inBody = !secret || (methods ?? tokenMethods ?? []).includes('client_secret_post')
    try {
      for (const [hint, token] of [['refresh_token', tokens.refresh], ['access_token', tokens.access]] as const) {
        if (!token) continue
        const body = new URLSearchParams({ token, token_type_hint: hint, ...(inBody ? { client_id: id, ...(secret ? { client_secret: secret } : {}) } : {}) })
        const headers: Record<string, string> = inBody ? {} : { authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` }
        const res = await figma.oauthFetch()(to, { method: 'POST', headers, body })
        await res.body?.cancel()
        if (!res.ok) log.warn('Figma didn’t revoke a login', { status: res.status })
      }
    } catch (e) {
      log.warn('a Figma login couldn’t be revoked', { reason: reason(e) })
    }
  }

  function expire(userId: Id, login: Login): void {
    if (logins.get(userId) !== login) return
    login.expired = true
    save(userId, login)
  }

  async function refresh(userId: Id, login: Login): Promise<string> {
    const client = clientOf(login.client)
    if (!client || !login.tokens.refresh) {
      expire(userId, login)
      throw problem.expired()
    }
    let next: Tokens
    try {
      // Not tied to the run that needs it: Figma may already have replaced the old token when the run is stopped.
      next = toTokens(await refreshAuthorization(login.server.issuer, { metadata: login.server, clientInformation: client, refreshToken: login.tokens.refresh, resource: figma.endpoint, fetchFn: figma.oauthFetch() }))
    } catch (e) {
      if (logins.get(userId) !== login) throw problem.disconnected()
      log.warn('a Figma login couldn’t be renewed', { userId, reason: reason(e) })
      const refusedClient = e instanceof InvalidClientError || e instanceof UnauthorizedClientError
      if (!refusedClient && !(e instanceof InvalidGrantError)) throw problem.unreachable()
      // Reconnecting uses the same app again, which would fail forever with one that Figma refuses.
      if (refusedClient) login.client = null
      expire(userId, login)
      throw problem.expired()
    }
    if (logins.get(userId) !== login) {
      void revoke(login, next)
      throw problem.disconnected()
    }
    login.tokens = next
    save(userId, login)
    return next.access
  }

  /** A token that should work. `refused` is one that Figma just didn't accept. Calls at the same time share one refresh. */
  async function accessToken(userId: Id, login: Login, refused: string | null = null): Promise<string> {
    const { access, expiresAt } = login.tokens
    if (access !== refused && (expiresAt === null || expiresAt - EARLY_MS > Date.now())) return access
    let running = refreshing.get(login)
    if (!running) {
      running = refresh(userId, login).finally(() => refreshing.delete(login))
      refreshing.set(login, running)
    }
    return running
  }

  const view = (login: Login | null): FigmaConnection =>
    login ? { status: login.expired ? 'expired' : 'connected', account: login.account, connectedAt: login.connectedAt } : { status: 'disconnected', account: null, connectedAt: null }

  // The server can stop while a member is removed, and a database can be replaced by another one.
  s.lifecycle.onStart('figma logins', () => {
    if (!existsSync(dir)) return
    for (const file of readdirSync(dir)) if (!file.endsWith('.json') || !s.users.find(file.slice(0, -5))) rmSync(join(dir, file), { force: true })
  })

  /** Null: the code was accepted, but the login that came with it doesn't work. */
  async function signIn(flow: Flow, code: string): Promise<Login | null> {
    const tokens = toTokens(
      await exchangeAuthorization(flow.server.issuer, {
        metadata: flow.server, clientInformation: clientOf(flow.client)!, authorizationCode: code, codeVerifier: flow.verifier, redirectUri: redirectUrl, resource: figma.endpoint, fetchFn: figma.oauthFetch(),
      }),
    )
    const login: Login = { account: null, connectedAt: nowIso(), expired: false, client: flow.client, server: flow.server, tokens }
    try {
      login.account = (await figma.account(tokens.access))?.slice(0, 200) ?? null
    } catch (e) {
      log.warn('Figma didn’t say whose account it is', { reason: reason(e) })
      // Anything else can be a bad moment, and the name isn't needed.
      if (e instanceof StreamableHTTPError && (e.code === 401 || e.code === 403)) {
        void revoke(login, tokens)
        return null
      }
    }
    return login
  }

  return {
    get: (actor) => view(load(actor.userId)),

    async connect({ userId }, input) {
      const own = input && { client_id: input.id.trim(), client_secret: input.secret.trim() }
      if (own && !own.client_id) throw invalid({ id: 'Enter the client ID.' })
      if (own && !own.client_secret) throw invalid({ secret: 'Enter the client secret.' })
      try {
        const { server, scope } = await discover()
        // When reconnecting, the app that worked before.
        let client: OAuthClient | null = own ?? load(userId)?.client ?? null
        if (!clientOf(client)) client = await register(server, scope)
        const state = randomToken()
        const { authorizationUrl, codeVerifier } = await startAuthorization(server.issuer, { metadata: server, clientInformation: clientOf(client)!, redirectUrl, state, resource: figma.endpoint, ...(scope ? { scope } : {}) })
        const flow: Flow = { state, url: authorizationUrl.href, verifier: codeVerifier, client, server, session: null, used: false }
        flows.set(userId, flow)
        setTimeout(() => {
          if (flows.get(userId) === flow) flows.delete(userId)
        }, FLOW_MS).unref()
      } catch (e) {
        if (e instanceof ApiError) throw e
        log.warn('a Figma sign-in couldn’t start', { reason: reason(e) })
        throw problem.unreachable()
      }
      // Our own address first. It gives this browser the cookie it needs to finish.
      return { url: `${config.app.origin}/api/figma/start` }
    },

    disconnect({ userId }) {
      if (remove(userId)) audit.record(userId, 'figma.disconnected')
    },

    begin(userId, session) {
      const flow = flows.get(userId)
      if (!flow || flow.used) return null
      flow.session = session
      return { url: flow.url, state: flow.state }
    },

    async finish(userId, session, state, query) {
      const flow = flows.get(userId)
      if (!flow || flow.used || flow.session !== session || !safeEqual(state, flow.state) || !safeEqual(query['state'] ?? '', flow.state)) return 'expired'
      flow.used = true
      try {
        // RFC 9207: the answer must come from the server that was asked.
        const { iss, error, code } = query
        if (iss === undefined ? flow.server.authorization_response_iss_parameter_supported === true : iss !== flow.server.issuer) {
          log.warn('a Figma sign-in came back from the wrong server')
          return 'failed'
        }
        if (error === 'access_denied') return 'cancelled'
        if (error || !code) return 'failed'
        const login = await signIn(flow, code)
        if (!login) return 'failed'
        // Disconnected, removed or started again in the meantime.
        if (flows.get(userId) !== flow) {
          void revoke(login, login.tokens)
          return 'expired'
        }
        save(userId, login)
        audit.record(userId, 'figma.connected')
        return 'connected'
      } catch (e) {
        log.warn('a Figma sign-in failed', { reason: reason(e) })
        return 'failed'
      } finally {
        if (flows.get(userId) === flow) flows.delete(userId)
      }
    },

    isConnected: (userId) => view(load(userId)).status === 'connected',

    async read(userId, tool, args, signal) {
      const login = load(userId)
      if (!login) throw problem.disconnected()
      if (login.expired) throw problem.expired()
      let result: FigmaResult | null
      try {
        const token = await accessToken(userId, login)
        result = await figma.call(token, tool, args, signal).catch(async (e: unknown) => {
          if (!isRefusedLogin(e)) throw e
          return figma.call(await accessToken(userId, login, token), tool, args, signal)
        })
      } catch (e) {
        if (e instanceof ApiError) throw e
        log.warn('Figma couldn’t be read', { tool, reason: reason(e) })
        if (isRefusedLogin(e)) {
          expire(userId, login)
          throw problem.expired()
        }
        const status = e instanceof StreamableHTTPError ? e.code : undefined
        throw status === 429 ? problem.limit() : status === 403 ? problem.access() : problem.unreachable()
      }
      // Whoever disconnects in the meantime doesn't want the answer used.
      if (logins.get(userId) !== login) throw problem.disconnected()
      if (!result) throw new ApiError('not_found', 'Figma doesn’t offer this any more.')
      if (result.isError && LIMIT.test(result.text)) throw problem.limit()
      if (result.isError && NO_ACCESS.test(result.text)) throw problem.access()
      return result
    },

    forget: (userId) => void remove(userId),
  }
}
