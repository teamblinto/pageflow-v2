import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'

/** Talks to Figma's MCP server. One short connection for each call, so nothing has to be kept alive. */

const MB = 1024 * 1024
const MAX_OAUTH = MB
const MAX_RESULT = 20 * MB
const OAUTH_MS = 15_000
const CALL_MS = 60_000
/** More pages of tools than any server has. */
const MAX_PAGES = 10

/** All that the AI can reach. Figma also has tools that write, and they must stay out of reach. */
export type FigmaTool = 'get_design_context' | 'get_metadata' | 'get_screenshot' | 'get_variable_defs'

export interface FigmaResult {
  text: string
  images: Uint8Array[]
  /** The call reached Figma, which then said no. `text` is its reason. */
  isError: boolean
}

/** What went wrong in a form that can be logged. Messages can repeat what was sent or what Figma answered, so they are left out. */
export function reason(e: unknown): string {
  if (e instanceof OAuthError) return e.errorCode
  if (e instanceof StreamableHTTPError) return `HTTP ${e.code ?? 'error'}`
  if (!(e instanceof Error)) return 'unknown'
  const code = (e.cause as { code?: unknown } | undefined)?.code
  return typeof code === 'string' ? `${e.name} ${code}` : e.name
}

/** Ends a response that is longer than it can reasonably be. */
function limited(res: Response, max: number): Response {
  if (!res.body) return res
  let size = 0
  const count = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > max) controller.error(new RangeError('The answer is too long.'))
      else controller.enqueue(chunk)
    },
  })
  return new Response(res.body.pipeThrough(count), { status: res.status, statusText: res.statusText, headers: res.headers })
}

function jsonField(text: string, name: string): string | null {
  try {
    const value = (JSON.parse(text) as Record<string, unknown> | null)?.[name]
    return typeof value === 'string' && value ? value : null
  } catch {
    return null
  }
}

/** `url` is Figma's server. Another one is only for tests. */
export function createFigmaClient({ url, version }: { url: string; version: string }) {
  const endpoint = new URL(url)
  const real = endpoint.hostname === 'mcp.figma.com'
  /** Where requests and members may be sent, whatever Figma's metadata or results say. */
  const allowed = (address: string | URL): boolean => {
    const to = URL.parse(address)
    if (!to || to.username || to.password) return false
    return real ? to.protocol === 'https:' && to.port === '' && /(^|\.)figma\.com$/.test(to.hostname) : to.origin === endpoint.origin
  }
  const guarded =
    (o: { max: number; signal: AbortSignal }): FetchLike =>
    async (input, init) => {
      if (!allowed(input)) throw new TypeError('This address isn’t Figma’s.')
      const signal = init?.signal ? AbortSignal.any([o.signal, init.signal]) : o.signal
      // A redirect could carry a token to another address.
      return limited(await fetch(input, { ...init, redirect: 'error', signal }), o.max)
    }

  async function withClient<T>(token: string, signal: AbortSignal, job: (client: Client) => Promise<T>): Promise<T> {
    const transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: guarded({ max: MAX_RESULT, signal }),
      reconnectionOptions: { maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1 },
    })
    const client = new Client({ name: 'Pageflow', version })
    try {
      await client.connect(transport, { signal, timeout: CALL_MS })
      return await job(client)
    } finally {
      await transport.terminateSession().catch(() => undefined)
      await client.close().catch(() => undefined)
    }
  }

  /** Null when it doesn't exist any more, or Figma says that it changes things. */
  async function findTool(client: Client, name: string, signal: AbortSignal) {
    let cursor: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const list = await client.listTools(cursor ? { cursor } : {}, { signal })
      const found = list.tools.find((t) => t.name === name)
      if (found) return found.annotations?.readOnlyHint === false ? null : found
      cursor = list.nextCursor
      if (!cursor) break
    }
    return null
  }

  /** Without the token: the address itself is the permission. */
  async function picture(link: string, signal: AbortSignal): Promise<Uint8Array> {
    const res = await guarded({ max: MAX_RESULT, signal })(link)
    if (!res.ok || !/^image\/(png|jpeg|webp)\b/.test(res.headers.get('content-type') ?? '')) {
      await res.body?.cancel()
      throw new TypeError('Figma sent no picture.')
    }
    return new Uint8Array(await res.arrayBuffer())
  }

  async function run(token: string, name: string, args: Record<string, unknown>, stop?: AbortSignal): Promise<FigmaResult | null> {
    const late = AbortSignal.timeout(CALL_MS)
    const signal = stop ? AbortSignal.any([late, stop]) : late
    const result = await withClient(token, signal, async (client) => {
      const tool = await findTool(client, name, signal)
      if (!tool) return null
      // Figma changes its tools now and then, and an argument it doesn't know would fail the whole call.
      const known = Object.keys(tool.inputSchema.properties ?? {})
      return client.callTool({ name, arguments: Object.fromEntries(Object.entries(args).filter(([key]) => known.includes(key))) }, undefined, { signal, timeout: CALL_MS })
    })
    if (!result) return null
    const texts: string[] = []
    const images: Uint8Array[] = []
    for (const item of result.content as { type: string; text?: string; data?: string }[]) {
      if (item.type === 'image' && item.data) images.push(Buffer.from(item.data, 'base64'))
      if (item.type !== 'text' || !item.text) continue
      const link = name === 'get_screenshot' ? jsonField(item.text, 'image_url') : null
      if (link) images.push(await picture(link, signal))
      else texts.push(item.text)
    }
    return { text: texts.join('\n\n'), images, isError: result.isError === true }
  }

  return {
    endpoint,
    allowed,
    /** For everything around signing in. */
    oauthFetch: (): FetchLike => guarded({ max: MAX_OAUTH, signal: AbortSignal.timeout(OAUTH_MS) }),
    /** Null when Figma doesn't offer the tool for reading any more. */
    call: (token: string, name: FigmaTool, args: Record<string, unknown>, signal: AbortSignal) => run(token, name, args, signal),
    /** The name of the account. Doesn't count towards Figma's limits. */
    async account(token: string): Promise<string | null> {
      const text = (await run(token, 'whoami', {}))?.text ?? ''
      return jsonField(text, 'email') ?? jsonField(text, 'handle') ?? /[^\s"'<>():,]+@[^\s"'<>():,]+\.[^\s"'<>():,]+/.exec(text)?.[0] ?? null
    },
  }
}
