import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createAdaptorServer } from '@hono/node-server'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cookieFor } from '../../test/helpers'
import { findChromium } from '../renderer/find'
import { MINUTE } from '../util'
import { image, richTemplate, setupPages, type TestPages } from './testPages'

const executablePath = findChromium(process.env['PAGEFLOW_CHROMIUM_PATH'] ?? null)
const skip = executablePath ? '' : ' (SKIPPED: no Chrome, Chromium or Edge on this machine)'

async function listen(server: Server, port = 0): Promise<number> {
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

/** Headers say what should happen. This shows that a browser does it, over real connections. */
describe.skipIf(!executablePath)(`pages in a real browser${skip}`, () => {
  let t: TestPages
  let server: Server
  let browser: Browser
  let outside: Server
  const arrived: string[] = []

  beforeAll(async () => {
    outside = createServer((req, res) => {
      arrived.push(req.url ?? '')
      res.setHeader('Access-Control-Allow-Origin', '*').end('x')
    })
    const free = createServer()
    const port = await listen(free)
    await new Promise((resolve) => free.close(resolve))
    const host = (name: string) => `http://${name}.localhost:${port}`
    t = setupPages({ env: { PAGEFLOW_APP_URL: host('pageflow'), PAGEFLOW_PUBLIC_URL: host('preview'), PAGEFLOW_PRIVATE_URL: host('pf') } })
    server = createAdaptorServer({ fetch: t.app.fetch }) as Server
    await listen(server, port)
    evil = `http://127.0.0.1:${await listen(outside)}`
    browser = await puppeteer.launch({ executablePath: executablePath!, headless: true, pipe: true, args: process.env['RENDERER_SANDBOX'] === 'off' ? ['--no-sandbox'] : [] })
  })
  afterAll(async () => {
    await browser?.close()
    server.closeAllConnections()
    server.close()
    outside.close()
    await t.cleanup()
  })
  let evil = ''

  const files = () => ({
    'index.html': richTemplate['index.html'].replace('<script src="script.js">', '<script type="module" src="script.js">'),
    'styles.css': richTemplate['styles.css'],
    'script.js': `document.body.dataset.ran = 'yes'
const attempt = (name, run) => Promise.resolve().then(run).then(() => name + ' worked', () => name + ' blocked')
Promise.all([
  attempt('outside', () => fetch('${evil}/fetch')),
  attempt('own host', () => fetch('/robots.txt')),
  attempt('app', () => fetch('${t.config.app.origin}/api/rpc/auth.me', { method: 'POST', body: '[]', credentials: 'include' })),
  attempt('image', () => new Promise((ok, no) => Object.assign(new Image(), { onload: ok, onerror: no, src: '${evil}/image' }))),
  attempt('inline', () => { const s = document.createElement('script'); s.textContent = 'window.added = 1'; document.body.append(s); if (!window.added) throw 0 }),
  attempt('eval', () => (0, eval)('1')),
  attempt('worker', () => navigator.serviceWorker.register('/robots.txt')),
]).then((all) => { document.body.dataset.attempts = all.filter((r) => r.endsWith('worked')).join() || 'none' })`,
  })
  const add = () => t.addProject({ files: files(), slots: { 'hero.title': 'Hello', 'hero.image': { src: `/media/${image('a')}`, alt: '' } } })
  const look = async (page: Page) => {
    await page.waitForSelector('body[data-attempts]', { timeout: 10_000 })
    return page.evaluate(() => {
      let cookies: string
      try {
        cookies = document.cookie
      } catch {
        cookies = 'no access'
      }
      return {
        origin: self.origin,
        cookies,
        colour: getComputedStyle(document.querySelector('h1')!).color,
        ownScript: document.body.dataset['ran'],
        inlineScript: document.documentElement.className,
        imageWidth: document.images[0]!.naturalWidth,
        worked: document.body.dataset['attempts'],
      }
    })
  }
  const loaded = { colour: 'rgb(0, 128, 128)', ownScript: 'yes', inlineScript: 'js', imageWidth: 1, worked: 'none' }

  it('shows a public page with its files and lets it reach nothing else', async () => {
    const { url } = await t.publishing.publish(t.member, add(), { slug: 'open-page', visibility: 'public', noindex: false })
    const page = await browser.newPage()
    await page.goto(url)
    expect(await look(page)).toEqual({ ...loaded, origin: t.config.public.origin, cookies: '' })
    expect(arrived).toEqual([])
  })

  it('takes a signed-in member from the link to the page, which then has no origin and no session', async () => {
    const { url } = await t.publishing.publish(t.member, add(), { slug: 'our-page', visibility: 'private', noindex: true })
    const page = await browser.newPage()
    expect((await page.goto(url))!.status()).toBe(404)
    expect(page.url()).toBe(`${t.config.app.origin}/open/our-page`)
    expect(await page.$eval('h1', (el) => el.textContent)).toBe('This page isn’t available')
    const [name, value] = cookieFor(t, t.member).split('=') as [string, string]
    await browser.setCookie({ name, value, domain: 'pageflow.localhost', path: '/', httpOnly: true, sameSite: 'Lax' })
    await page.goto(url)
    expect(page.url()).toContain(`${t.config.private.origin}/_v/`)
    expect(await look(page)).toEqual({ ...loaded, origin: 'null', cookies: 'no access' })
    expect(arrived).toEqual([])
  })

  it('lets a guest load a shared page again after its address has expired', async () => {
    const id = add()
    await t.publishing.publish(t.member, id, { slug: 'shared-page', visibility: 'private', noindex: true })
    const { url } = await t.publishing.createShareLink(t.member, id, { label: '', days: 7 })
    const context = await browser.createBrowserContext()
    const page = await context.newPage()
    await page.goto(url!)
    const first = page.url()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * MINUTE })
    try {
      await page.reload()
      expect(await look(page)).toEqual({ ...loaded, origin: 'null', cookies: 'no access' })
      expect(page.url()).toContain(`${t.config.private.origin}/_v/`)
      expect(page.url()).not.toBe(first)
    } finally {
      vi.useRealTimers()
      await context.close()
    }
  })

  it('shows a preview in the app’s frame and in no other', async () => {
    const preview = await t.previews.create(t.member, { kind: 'project', projectId: add(), rev: 1 })
    const page = await browser.newPage()
    const frame = async (origin: string) => {
      await page.goto(`${origin}/nothing`)
      return page.evaluate(
        (src) =>
          new Promise<string>((resolve) => {
            addEventListener('message', (e: MessageEvent<{ source?: string; type?: string }>) => e.data.type === 'ready' && resolve(`${e.data.source} from ${e.origin}`))
            const el = Object.assign(document.createElement('iframe'), { src })
            el.setAttribute('sandbox', 'allow-scripts')
            document.body.append(el)
            setTimeout(() => resolve('nothing'), 2000)
          }),
        preview.url,
      )
    }
    expect(await frame(t.config.app.origin)).toBe('pageflow-preview from null')
    // This one has no policy of its own, so only the preview’s can stop it.
    expect(await frame(evil)).toBe('nothing')
  })
})
