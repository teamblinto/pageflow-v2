import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ApiError } from '@pageflow/shared'
import { z } from 'zod'
import type { Config } from '../config'
import type { Logger } from '../log'
import type { Renderer, RenderResult, Services } from '../services'
import { errorText, randomToken } from '../util'
import { findChromium } from './find'
import { bareEnv, killTree, waitForExit } from './processes'
import { encodeRequest, MAX_RESPONSE, readText, renderFailure, renderResponse } from './protocol'

export { MAX_RENDER_MEDIA, RENDER_MEDIA } from './protocol'

interface Endpoint {
  url: string
  token: string
}

/**
 * How to start `main.ts` as its own process. From source that takes tsx, like the server
 * itself. The production build puts it next to the server's bundle, as `renderer.js`.
 */
function entry(): string[] {
  if (!import.meta.url.endsWith('.ts')) return [fileURLToPath(new URL('./renderer.js', import.meta.url))]
  const tsx = createRequire(import.meta.url).resolve('tsx')
  return ['--import', pathToFileURL(tsx).href, fileURLToPath(new URL('./main.ts', import.meta.url))]
}

const ready = z.object({ port: z.number().int() })
const START_MS = 30_000

/** The renderer as a child process, for development and for a server without containers. Starts when it is first needed. */
class RendererProcess {
  #child: ChildProcess | null = null
  #endpoint: Promise<Endpoint> | null = null
  #stopped = false
  constructor(
    private readonly config: Config,
    private readonly log: Logger,
  ) {}

  endpoint(): Promise<Endpoint> {
    if (this.#stopped) return Promise.reject(new Error('The server is stopping.'))
    if (this.#endpoint) return this.#endpoint
    const starting = this.#start()
    this.#endpoint = starting
    starting.catch(() => this.#forget(starting))
    return starting
  }

  async #start(): Promise<Endpoint> {
    // Looked up here, so the child doesn't need to know where this user's files are.
    const chromium = findChromium(this.config.renderer.chromiumPath)
    if (!chromium) throw new Error('No Chrome, Chromium or Edge was found. Install one, or set PAGEFLOW_CHROMIUM_PATH.')
    const token = randomToken()
    const sandbox = process.env['RENDERER_SANDBOX']
    const child = spawn(process.execPath, entry(), {
      env: { ...bareEnv(), RENDERER_PORT: '0', RENDERER_TOKEN: token, RENDERER_CHROMIUM_PATH: chromium, ...(sandbox ? { RENDERER_SANDBOX: sandbox } : {}) },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    })
    this.#child = child
    this.#forward(child)
    let timer: NodeJS.Timeout | undefined
    try {
      const port = await new Promise<number>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('The renderer took too long to start.')), START_MS)
        child.once('error', reject)
        child.once('exit', (code) => reject(new Error(`The renderer ended while it started (${code}).`)))
        child.once('message', (message) => {
          const parsed = ready.safeParse(message)
          if (parsed.success) resolve(parsed.data.port)
          else reject(new Error('The renderer sent something unexpected.'))
        })
      })
      const endpoint = this.#endpoint
      child.once('exit', (code) => {
        if (!this.#stopped) this.log.warn('the renderer ended and starts again when it’s needed', { code })
        this.#forget(endpoint)
      })
      return { url: `http://127.0.0.1:${port}`, token }
    } catch (e) {
      await killTree(child)
      throw e
    } finally {
      clearTimeout(timer)
    }
  }
  /** After a lost connection: waits until it's clear whether the process is gone, so the next call starts a new one. */
  async settle(): Promise<void> {
    if (this.#child) await waitForExit(this.#child, 1000)
  }
  #forget(endpoint: Promise<Endpoint> | null): void {
    if (this.#endpoint === endpoint) this.#endpoint = null
  }
  /** Its log lines become ours. */
  #forward(child: ChildProcess): void {
    const line = z.looseObject({ level: z.enum(['debug', 'info', 'warn', 'error']), msg: z.string(), t: z.string() })
    const read = (text: string) => {
      try {
        const { level, msg, t: _t, ...fields } = line.parse(JSON.parse(text))
        this.log[level](msg, fields)
      } catch {
        this.log.warn('renderer', { output: text })
      }
    }
    for (const stream of [child.stdout, child.stderr]) if (stream) createInterface({ input: stream }).on('line', read)
  }

  async stop(): Promise<void> {
    this.#stopped = true
    const child = this.#child
    if (!child) return
    // It closes Chromium and ends when this connection does. Killing it would leave files behind.
    if (child.connected) child.disconnect()
    if (!(await waitForExit(child, 8000))) await killTree(child)
  }
}

const unavailable = () => new ApiError('network', 'The page checker isn’t available right now. Try again in a few minutes.')
/** Long enough for a full queue in front of this page. */
const RENDER_MS = 3 * 60_000

/** Rendering, in a process that has no secrets. Throws `invalid` when the page itself is the problem and `network` when Chromium can't be reached. */
export function createRenderer(s: Services): Renderer {
  const { config, log } = s
  const child = config.renderer.url ? null : new RendererProcess(config, log)
  if (child) s.lifecycle.onStop('renderer', () => child.stop())
  const remote: Endpoint = { url: (config.renderer.url ?? '').replace(/\/+$/, ''), token: config.renderer.token ?? '' }
  const endpoint = () => child?.endpoint() ?? Promise.resolve(remote)

  const send = async (body: string): Promise<Response> => {
    const { url, token } = await endpoint()
    return fetch(`${url}/render`, { method: 'POST', body, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(RENDER_MS), redirect: 'error' })
  }
  const receive = async (res: Response): Promise<RenderResult> => {
    const text = res.body && (await readText(res.body, MAX_RESPONSE))
    const body: unknown = JSON.parse(text ?? 'null')
    if (res.ok) return renderResponse.parse(body)
    const { message } = renderFailure.parse(body)
    if (res.status === 422 || res.status === 413) throw new ApiError('invalid', message)
    throw new Error(`The renderer answered ${res.status}: ${message}`)
  }
  return {
    async render(input) {
      const body = encodeRequest(input)
      try {
        // A child that ended in the middle starts again. One more try is enough to tell.
        const res = await send(body).catch(async (e: unknown) => {
          if (!child || s.lifecycle.stopping || !(e instanceof TypeError)) throw e
          await child.settle()
          return send(body)
        })
        return await receive(res)
      } catch (e) {
        if (e instanceof ApiError) throw e
        log.error('a page can’t be rendered', { reason: errorText(e), cause: e instanceof Error && e.cause ? errorText(e.cause) : null })
        throw unavailable()
      }
    },
    async available() {
      try {
        const { url } = await endpoint()
        return (await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(40_000) })).ok
      } catch (e) {
        log.warn('the renderer isn’t available', { reason: errorText(e) })
        return false
      }
    },
  }
}
