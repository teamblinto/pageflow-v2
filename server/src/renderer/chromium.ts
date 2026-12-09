import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import puppeteer, { type Browser, type HTTPRequest, type Page } from 'puppeteer-core'
import type { Logger } from '../log'
import type { RenderInput, RenderResult } from '../services'
import { DAY, errorText } from '../util'
import { measureExpression, type Measured } from './measure'
import { bareEnv, killTree, waitForExit } from './processes'
import { MAX_SCREENSHOT_HEIGHT, RENDER_MEDIA, RENDER_ORIGIN } from './protocol'

/** The page is to blame, not the renderer. The message says why, for whoever edits the page. */
export class PageFailed extends Error {}
/** There is no browser to render with, or too many others are waiting for it. */
export class Unavailable extends Error {}

const DOCUMENT = `${RENDER_ORIGIN}/`
/** The document carries its own policy. This repeats it and adds the sandbox previews run in. */
const POLICY = `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: ${RENDER_MEDIA}; font-src data:; base-uri 'none'; form-action 'none'; webrtc 'block'`

/**
 * Every request is answered or refused below. These flags are the wall behind that: no name
 * or address resolves, and the only proxy is a closed port, also for this machine itself.
 */
export const NO_NETWORK = [
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=<-loopback>',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--dns-prefetch-disable',
  '--disable-quic',
  '--no-pings',
]
const FLAGS = [
  ...NO_NETWORK,
  '--block-new-web-contents',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-domain-reliability',
  '--disable-gpu',
  '--disable-sync',
  '--font-render-hinting=none',
  '--force-color-profile=srgb',
  '--hide-scrollbars',
  '--js-flags=--max-old-space-size=512',
  '--mute-audio',
  '--no-default-browser-check',
  '--no-first-run',
]
/** A page has no use for these here, and they open connections of their own. */
const WITHOUT_SOCKETS = `for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebSocket', 'WebSocketStream', 'WebTransport']) delete globalThis[name]`

export interface ChromiumOptions {
  executablePath: string
  /** Chromium's own sandbox. Off only where the container is the boundary and it can't start. */
  sandbox: boolean
  log: Logger
  /** For one page, from its first byte to its picture. */
  timeoutMs?: number
  /** A browser is replaced after this many pages. */
  maxRenders?: number
  /** A browser without work is closed after this long. */
  idleMs?: number
}

const PROFILE = 'pageflow-chromium-'
/** Removes profiles that a killed renderer left behind. */
export async function removeOldProfiles(): Promise<void> {
  for (const name of await readdir(tmpdir()).catch(() => [])) {
    if (!name.startsWith(PROFILE)) continue
    const path = join(tmpdir(), name)
    const info = await stat(path).catch(() => null)
    if (info && Date.now() - info.mtimeMs > DAY) await rm(path, { recursive: true, force: true }).catch(() => undefined)
  }
}

interface Running {
  browser: Browser
  profile: string
  renders: number
}

/** One browser that renders one page at a time, so ending a page that hangs hurts nobody else. Adapted from bitz. */
export class Chromium {
  #running: Running | null = null
  #idle: NodeJS.Timeout | undefined
  readonly #timeoutMs: number
  constructor(private readonly o: ChromiumOptions) {
    this.#timeoutMs = o.timeoutMs ?? 20_000
  }

  async render(input: RenderInput): Promise<RenderResult> {
    clearTimeout(this.#idle)
    const running = await this.start()
    running.renders++
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new PageFailed('The page stops responding, probably because its script never finishes.')), this.#timeoutMs)
    })
    let healthy = false
    try {
      const result = await Promise.race([this.#page(running.browser, input), late])
      healthy = true
      return result
    } catch (e) {
      if (e instanceof PageFailed) throw e
      if (!running.browser.connected) throw new PageFailed('The page makes the browser crash.')
      throw new PageFailed(`The page can’t be shown: ${errorText(e).slice(0, 200)}`)
    } finally {
      clearTimeout(timer)
      // After a failure nobody knows what still runs in there.
      if (!healthy || running.renders >= (this.o.maxRenders ?? 100)) await this.close(!healthy)
      else this.#idle = setTimeout(() => void this.close(), this.o.idleMs ?? 5 * 60_000).unref()
    }
  }

  async start(): Promise<Running> {
    if (this.#running?.browser.connected) return this.#running
    await this.close(true)
    const profile = await mkdtemp(join(tmpdir(), PROFILE))
    try {
      const browser = await puppeteer.launch({
        executablePath: this.o.executablePath,
        headless: true,
        // A pipe instead of a port: nothing else can connect, and Chromium ends when this process does.
        pipe: true,
        args: [...FLAGS, ...(this.o.sandbox ? [] : ['--no-sandbox'])],
        env: { ...bareEnv(), HOME: profile },
        userDataDir: profile,
        defaultViewport: null,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
        timeout: 30_000,
      })
      return (this.#running = { browser, profile, renders: 0 })
    } catch (e) {
      await rm(profile, { recursive: true, force: true }).catch(() => undefined)
      this.o.log.error('Chromium can’t start', { path: this.o.executablePath, reason: errorText(e).slice(0, 1000) })
      throw new Unavailable('Chromium can’t start.')
    }
  }

  async close(kill = false): Promise<void> {
    clearTimeout(this.#idle)
    const running = this.#running
    if (!running) return
    this.#running = null
    const child = running.browser.process()
    if (!kill) {
      const closing = running.browser.close().catch(() => undefined)
      if (child) await Promise.race([closing, waitForExit(child, 5000)])
    }
    if (child) await killTree(child)
    // Windows holds on to files for a moment after a process has ended.
    await rm(running.profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }).catch(() => undefined)
  }

  async #page(browser: Browser, input: RenderInput): Promise<RenderResult> {
    const context = await browser.createBrowserContext({ downloadBehavior: { policy: 'deny' } })
    try {
      const page = await context.newPage()
      context.on('targetcreated', (target) => {
        if (target !== page.target()) void target.page().then((extra) => extra?.close()).catch(() => undefined)
      })
      const crashed = new Promise<never>((_, reject) => {
        page.once('error', () => reject(new PageFailed('The page makes the browser crash.')))
      })
      crashed.catch(() => undefined)
      return await Promise.race([look(page, input), crashed])
    } finally {
      // A page that hangs never closes. Then the timeout ends the whole browser.
      await context.close().catch(() => undefined)
    }
  }
}

/** Gives the page its own files once and nothing else, ever. */
function answer(input: RenderInput): (request: HTTPRequest) => void {
  const media = new Map(input.media.map((m) => [RENDER_MEDIA + m.name, m]))
  let opened = false
  const reply = (request: HTTPRequest): Promise<void> => {
    const url = request.url()
    if (request.isNavigationRequest()) {
      // `aborted` leaves the current document where it is. Other reasons replace it with an error page.
      if (opened || url !== DOCUMENT) return request.abort('aborted')
      opened = true
      return request.respond({ status: 200, contentType: 'text/html; charset=utf-8', headers: { 'Content-Security-Policy': POLICY, 'X-DNS-Prefetch-Control': 'off' }, body: input.html })
    }
    if (/^(data|blob):/.test(url)) return request.continue()
    const file = media.get(url)
    if (!file) return request.abort('blockedbyclient')
    return request.respond({ status: 200, contentType: file.mime, headers: { 'Access-Control-Allow-Origin': '*' }, body: file.data })
  }
  return (request) => void reply(request).catch(() => undefined)
}

async function look(page: Page, input: RenderInput): Promise<RenderResult> {
  const scriptErrors: string[] = []
  page.on('pageerror', (e) => {
    const text = errorText(e).split('\n')[0]!.slice(0, 300)
    if (scriptErrors.length < 5 && !scriptErrors.includes(text)) scriptErrors.push(text)
  })
  page.on('dialog', (dialog) => void dialog.dismiss().catch(() => undefined))
  await page.setViewport({ width: input.width, height: input.width < 700 ? 844 : 800 })
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
  await page.evaluateOnNewDocument(WITHOUT_SOCKETS)
  await page.setRequestInterception(true)
  page.on('request', answer(input))
  await page.goto(DOCUMENT, { waitUntil: 'load', timeout: 0 })

  const cdp = await page.createCDPSession()
  const left = new PageFailed('The page goes to another address by itself.')
  const here = () => page.url().split('#')[0] === DOCUMENT
  if (!here()) throw left
  const { frameTree } = await cdp.send('Page.getFrameTree')
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'pageflow' })
  const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', { contextId: executionContextId, expression: measureExpression(5000), awaitPromise: true, returnByValue: true }).catch((e: unknown) => {
    throw here() ? e : left
  })
  if (!here()) throw left
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  const measured = result.value as Measured
  const height = Math.max(1, Math.min(measured.height, MAX_SCREENSHOT_HEIGHT))
  const screenshot = input.screenshot ? await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: input.width, height }, captureBeyondViewport: true }) : null
  return { ...measured, scriptErrors, screenshot }
}

const MAX_WAITING = 40
/** A few browsers side by side. Whoever comes later waits for a free one. */
export class RenderPool {
  readonly #free: Chromium[]
  readonly #all: readonly Chromium[]
  readonly #waiting: ((browser: Chromium) => void)[] = []
  #proven = false
  constructor(o: ChromiumOptions, size = 2) {
    this.#all = Array.from({ length: size }, () => new Chromium(o))
    this.#free = [...this.#all]
  }
  /** `cancelled` is asked when it's this page's turn: nobody may be waiting for it any more. */
  async render(input: RenderInput, cancelled: () => boolean = () => false): Promise<RenderResult> {
    const browser = await this.#take()
    try {
      if (cancelled()) throw new Unavailable('Nobody waits for this page any more.')
      const result = await browser.render(input)
      this.#proven = true
      return result
    } finally {
      this.#give(browser)
    }
  }
  /** Starts a browser once to find out. After that, pages tell. */
  async available(): Promise<boolean> {
    if (this.#proven) return true
    const browser = await this.#take().catch(() => null)
    if (!browser) return true
    try {
      await browser.start()
      return (this.#proven = true)
    } catch {
      return false
    } finally {
      this.#give(browser)
    }
  }
  async close(): Promise<void> {
    await Promise.all(this.#all.map((browser) => browser.close()))
  }
  #take(): Promise<Chromium> {
    // The last one given back comes first, so a second browser starts only when it's needed.
    const browser = this.#free.pop()
    if (browser) return Promise.resolve(browser)
    if (this.#waiting.length >= MAX_WAITING) return Promise.reject(new Unavailable('Too many pages are waiting.'))
    return new Promise((resolve) => this.#waiting.push(resolve))
  }
  #give(browser: Chromium): void {
    const next = this.#waiting.shift()
    if (next) next(browser)
    else this.#free.push(browser)
  }
}
