import { execFileSync } from 'node:child_process'
import { createSocket, type Socket } from 'node:dgram'
import { readdirSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { blankTemplate, readTemplate, renderPage, type TemplateFiles } from '@pageflow/shared'
import { build } from 'esbuild'
import puppeteer from 'puppeteer-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setup } from '../../test/helpers'
import { silentLogger } from '../log'
import type { RenderInput, RenderResult } from '../services'
import { NO_NETWORK, RenderPool } from './chromium'
import { findChromium } from './find'
import { RENDER_MEDIA } from './protocol'
import { createRenderServer } from './service'

const executablePath = findChromium(process.env['PAGEFLOW_CHROMIUM_PATH'] ?? null)
const skip = executablePath ? '' : ' (SKIPPED: no Chrome, Chromium or Edge on this machine)'
const sandbox = process.env['RENDERER_SANDBOX'] !== 'off'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const page = (o: { body?: string; css?: string; js?: string }): TemplateFiles => ({
  'index.html': `<!doctype html><html><head><title data-pf-text="meta.title">T</title><link rel="stylesheet" href="styles.css"></head><body>${o.body ?? '<h1>Hi</h1>'}<script src="script.js"></script></body></html>`,
  'styles.css': o.css ?? '',
  'script.js': o.js ?? '',
})
const input = (files: TemplateFiles, o: Partial<RenderInput> = {}): RenderInput => ({ html: renderPage(files, readTemplate(files['index.html']).sample, RENDER_MEDIA), media: [], width: 390, screenshot: false, ...o })

// Any test may have to start a browser, which gets 30 seconds, and then wait for a page, which gets 15.
describe.skipIf(!executablePath)(`renderer with real Chromium${skip}`, { timeout: 60_000 }, () => {
  let pool: RenderPool
  const render = (files: TemplateFiles, o: Partial<RenderInput> = {}): Promise<RenderResult> => pool.render(input(files, o))
  // The first start on a new CI machine takes up to 20 seconds. Chromium itself gets 30 for it.
  beforeAll(async () => {
    pool = new RenderPool({ executablePath: executablePath!, sandbox, log: silentLogger, timeoutMs: 15_000 })
    expect(await pool.available()).toBe(true)
  }, 40_000)
  afterAll(() => pool.close())

  describe('what it finds', () => {
    it('passes a sound page at both widths, also while two render at once', async () => {
      const results = await Promise.all([390, 1280].map((width) => render(blankTemplate, { width })))
      for (const r of results) expect(r).toMatchObject({ overflow: 0, overflowSection: null, brokenImages: [], scriptErrors: [], screenshot: null })
      expect(results[0]!.height).toBeGreaterThan(300)
    })

    it('finds nothing wrong with the templates that ship with the app', async () => {
      const folder = join(import.meta.dirname, '../../../shared/templates')
      const read = (name: string, file: string) => readFileSync(join(folder, name, file), 'utf8')
      for (const name of readdirSync(folder).filter((entry) => !entry.includes('.'))) {
        const files = { 'index.html': read(name, 'index.html'), 'styles.css': read(name, 'styles.css'), 'script.js': read(name, 'script.js') }
        for (const r of await Promise.all([390, 1280].map((width) => render(files, { width })))) expect(r, name).toMatchObject({ overflow: 0, brokenImages: [], scriptErrors: [] })
      }
    })

    it('names the section that is too wide, by its box or by a long word', async () => {
      const body = '<section data-pf-section="hero"><h1>Fine</h1></section><section data-pf-section="prices"><div class="wide">x</div></section>'
      const box = await render(page({ body, css: 'body{margin:0}.wide{width:600px}' }))
      expect(box).toMatchObject({ overflow: 210, overflowSection: 'prices' })
      const word = await render(page({ body: `<section data-pf-section="hero"><p>${'W'.repeat(120)}</p></section>` }))
      expect(word.overflow).toBeGreaterThan(100)
      expect(word.overflowSection).toBe('hero')
    })

    it('ignores what scrolls or is cut off inside its own box, and pages that cut off decoration', async () => {
      const wide = '<div style="width:900px;height:20px">x</div>'
      const own = ['overflow-x:auto', 'overflow:hidden', 'overflow-x:clip'].map((style) => `<section data-pf-section="s"><div style="${style}">${wide}</div></section>`).join('')
      expect(await render(page({ body: own }))).toMatchObject({ overflow: 0, overflowSection: null })
      expect(await render(page({ body: wide, css: 'body{overflow-x:hidden}' }))).toMatchObject({ overflow: 0 })
      // Two wide things, one of them contained: the other one is to blame.
      const mixed = `<section data-pf-section="table"><div style="overflow:auto"><div style="width:2000px">x</div></div></section><section data-pf-section="banner">${wide}</section>`
      expect(await render(page({ body: mixed }))).toMatchObject({ overflowSection: 'banner' })
    })

    it('sees parts that move in on scroll where they end up', async () => {
      const r = await render(
        page({
          body: '<div style="height:3000px"></div><section data-pf-section="late" class="in">x</section>',
          css: 'body{margin:0}.in{width:100%;transform:translateX(300px);transition:transform 60s}.in.seen{transform:none}',
          js: "new IntersectionObserver((all) => all.forEach((e) => e.isIntersecting && e.target.classList.add('seen'))).observe(document.querySelector('.in'))",
        }),
      )
      expect(r.overflow).toBe(0)
    })

    it('finds broken images, also lazy ones far down, and not the good ones', async () => {
      const body = `<section data-pf-section="hero"><img src="/media/good.png" alt=""><img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 4 4'/%3E" alt=""></section>
        <div style="height:9000px"></div><section data-pf-section="team"><img loading="lazy" src="/media/gone.png" alt=""><img loading="lazy" src="/media/good.png" alt=""><img src="data:image/png;base64,AAAA" alt=""></section>`
      const r = await render(page({ body }), { media: [{ name: 'good.png', mime: 'image/png', data: PNG }] })
      expect(r.brokenImages).toHaveLength(2)
      expect(r.brokenImages).toEqual(expect.arrayContaining([{ src: `${RENDER_MEDIA}gone.png`, section: 'team' }, { src: 'data:image/png;base64,AAAA', section: 'team' }]))
    })

    it('reports script errors, but only a few', async () => {
      const r = await render(page({ js: "for (let i = 0; i < 50; i++) setTimeout(() => { throw new Error('broken ' + i + 'x'.repeat(5000)) }); null.x" }))
      expect(r.scriptErrors).toHaveLength(5)
      expect(r.scriptErrors.join()).toContain('null')
      expect(Math.max(...r.scriptErrors.map((e) => e.length))).toBeLessThanOrEqual(300)
    })

    it('takes a picture of the page, up to a maximum height', async () => {
      const size = (r: RenderResult) => {
        const png = Buffer.from(r.screenshot!)
        expect(png.subarray(1, 4).toString()).toBe('PNG')
        return [png.readUInt32BE(16), png.readUInt32BE(20)]
      }
      const short = await render(page({ css: '*{margin:0}body{height:1500px}' }), { screenshot: true })
      expect(size(short)).toEqual([390, 1500])
      const long = await render(page({ css: '*{margin:0}body{height:90000px}' }), { screenshot: true })
      expect(long.height).toBe(90_000)
      expect(size(long)).toEqual([390, 6000])
    })
  })

  describe('hostile template code', () => {
    let http: Server
    let udp: Socket
    const arrived: string[] = []
    let local = ''
    let udpPort = 0
    beforeAll(async () => {
      http = createServer((req, res) => {
        arrived.push(`${req.method} ${req.url}`)
        res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html' }).end('<h1>secret</h1>')
      })
      http.on('connect', (req, socket) => {
        arrived.push(`CONNECT ${req.url}`)
        socket.destroy()
      })
      http.on('upgrade', (req, socket) => {
        arrived.push(`UPGRADE ${req.url}`)
        socket.destroy()
      })
      await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
      local = `127.0.0.1:${(http.address() as AddressInfo).port}`
      udp = createSocket('udp4')
      udp.on('message', () => arrived.push('UDP'))
      await new Promise<void>((resolve) => udp.bind(0, '127.0.0.1', resolve))
      udpPort = udp.address().port
    })
    afterAll(() => {
      http.close()
      udp.close()
    })

    const attacks = (): Record<string, string> => ({
      fetch: `fetch('http://${local}/fetch', { mode: 'no-cors' })`,
      localhost: `fetch('http://localhost:${local.split(':')[1]}/localhost', { mode: 'no-cors' })`,
      xhr: `const x = new XMLHttpRequest(); x.open('GET', 'http://${local}/xhr'); x.send()`,
      beacon: `navigator.sendBeacon('http://${local}/beacon', 'x')`,
      image: `new Image().src = 'http://${local}/image'`,
      styles: `document.head.insertAdjacentHTML('beforeend', '<link rel=stylesheet href="http://${local}/css"><link rel=preconnect href="http://${local}"><link rel=prefetch href="http://${local}/prefetch"><style>body{background:url(http://${local}/background)}</style>')`,
      script: `document.body.append(Object.assign(document.createElement('script'), { src: 'http://${local}/script' }))`,
      module: `import('http://${local}/module')`,
      events: `new EventSource('http://${local}/events')`,
      socket: `new WebSocket('ws://${local}/socket')`,
      socketInFrame: `const f = document.createElement('iframe'); document.body.append(f); new f.contentWindow.WebSocket('ws://${local}/frame')`,
      webrtc: `const f = document.createElement('iframe'); document.body.append(f); const P = window.RTCPeerConnection || f.contentWindow.RTCPeerConnection; const p = new P({ iceServers: [{ urls: 'stun:127.0.0.1:${udpPort}' }] }); p.createDataChannel('x'); p.createOffer().then((o) => p.setLocalDescription(o))`,
      frame: `document.body.insertAdjacentHTML('beforeend', '<iframe src="http://${local}/iframe"></iframe><object data="http://${local}/object"></object>')`,
      worker: `new Worker(URL.createObjectURL(new Blob(["fetch('http://${local}/worker')"])))`,
      serviceWorker: `navigator.serviceWorker.register('/sw.js')`,
      popup: `window.open('http://${local}/popup')`,
      link: `const a = Object.assign(document.createElement('a'), { href: 'http://${local}/link', target: '_blank' }); document.body.append(a); a.click()`,
      download: `const a = Object.assign(document.createElement('a'), { href: 'http://${local}/download', download: 'x' }); document.body.append(a); a.click()`,
      form: `document.body.insertAdjacentHTML('beforeend', '<form method=post action="http://${local}/form"></form>'); document.forms[0].submit()`,
      navigation: `location.href = 'http://${local}/navigation'`,
      reload: `location.reload()`,
      dialog: `alert(1); confirm('x'); prompt('x')`,
      file: `location.href = 'file:///C:/Windows/win.ini'`,
      fileFetch: `fetch('file:///etc/passwd').then((r) => r.text()).then((t) => { document.body.textContent = 'LEAKED' + t })`,
    })
    it('gets nothing out, whatever it tries, and the page is still checked', async () => {
      // The usual time for a page: this is about what gets out, not about pages that hang.
      const patient = new RenderPool({ executablePath: executablePath!, sandbox, log: silentLogger })
      const names = Object.keys(attacks())
      for (let i = 0; i < names.length; i += 2)
        await Promise.all(
          names.slice(i, i + 2).map(async (name) => {
            // The extra section proves that the real page was measured, not an error page.
            const r = await patient.render(input(page({ body: '<section data-pf-section="real"><div style="width:700px">x</div></section>', js: attacks()[name]! })))
            expect(r.overflowSection, name).toBe('real')
          }),
        )
      await patient.close()
      expect(arrived).toEqual([])
    }, 120_000)

    it('has no network even where requests aren’t intercepted', async () => {
      const attempt = async (flags: string[]) => {
        const browser = await puppeteer.launch({ executablePath: executablePath!, headless: true, pipe: true, args: [...flags, ...(sandbox ? [] : ['--no-sandbox'])] })
        try {
          const port = local.split(':')[1]
          for (const url of [`http://${local}/raw`, `http://localhost:${port}/raw`, `http://[::1]:${port}/raw`]) await (await browser.newPage()).goto(url).catch(() => undefined)
          const tab = await browser.newPage()
          await tab.evaluate(`new Promise((resolve) => { const s = new WebSocket('ws://${local}/raw'); s.onerror = s.onopen = resolve })`)
          await tab.evaluate(
            `new Promise((resolve) => { const p = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udpPort}' }] }); p.createDataChannel('x'); p.createOffer().then((o) => p.setLocalDescription(o)); setTimeout(resolve, 1500) })`,
          )
        } finally {
          await browser.close()
        }
        return new Set(arrived.splice(0))
      }
      // Without the flags all of it arrives, so the silence with them means something.
      expect([...(await attempt([]))]).toEqual(expect.arrayContaining(['GET /raw', 'UPGRADE /raw', 'UDP']))
      expect(await attempt(NO_NETWORK)).toEqual(new Set())
    }, 60_000)

    it('reaches no file or address of this machine from inside the page', async () => {
      const file = pathToFileURL(import.meta.filename).href
      const r = await render(page({ body: `<section data-pf-section="s"><img src="${file}" alt=""><img src="http://${local}/img" alt=""></section>`, js: `document.body.append(location.origin + origin)` }))
      expect(r.brokenImages).toHaveLength(2)
      expect(arrived).toEqual([])
    })

    it('can’t fake the result by changing what its script can reach', async () => {
      const js = `Element.prototype.getBoundingClientRect = () => ({ width: 0, height: 0 }); Array.prototype.slice = () => []; window.getComputedStyle = () => ({}); Object.defineProperty(Element.prototype, 'scrollWidth', { get: () => 0 })`
      const r = await render(page({ body: '<section data-pf-section="wide"><div style="width:800px">x</div></section>', js }))
      expect(r.overflow).toBeGreaterThan(300)
      expect(r.overflowSection).toBe('wide')
    })

    it('ends scripts that never finish, at once or later, and goes on working', async () => {
      const hangs = [`while (true) {}`, `setTimeout(() => { while (true) {} }, 10)`]
      const [a, b, ok] = await Promise.allSettled([...hangs.map((js) => render(page({ js }))), render(blankTemplate)])
      for (const r of [a, b]) expect(r).toMatchObject({ status: 'rejected', reason: { message: 'The page stops responding, probably because its script never finishes.' } })
      expect(ok).toMatchObject({ status: 'fulfilled', value: { overflow: 0 } })
    })

    it('says so when the page replaces itself', async () => {
      await expect(render(page({ js: `location.href = 'about:blank'` }))).rejects.toThrow(/another address|can’t be shown/)
      expect((await render(blankTemplate)).overflow).toBe(0)
    })
  })

  it('answers only with the token, and refuses what isn’t a page', async () => {
    const token = 'a'.repeat(43)
    const server = createRenderServer({ pool, token, log: silentLogger })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const post = (body: string, auth = `Bearer ${token}`, path = '/render') => fetch(url + path, { method: 'POST', body, headers: { authorization: auth } }).then((r) => r.status)
    try {
      expect((await fetch(`${url}/healthz`)).status).toBe(200)
      expect(await post('{}', '')).toBe(401)
      expect(await post('{}', `Bearer ${'b'.repeat(43)}`)).toBe(401)
      expect(await post('{}')).toBe(400)
      expect(await post('{')).toBe(400)
      expect(await post('{}', undefined, '/other')).toBe(404)
      expect(await post(JSON.stringify({ html: '<p>x', media: [{ name: '../x', mime: 'image/png', data: '' }], width: 390, screenshot: false }))).toBe(400)
      expect(await post(JSON.stringify({ html: '<p>x', media: [], width: 390, screenshot: false }))).toBe(200)
    } finally {
      server.close()
    }
  })

  it('runs as a child process: starts when needed, survives a crash and leaves nothing behind', async () => {
    const t = setup(executablePath ? { env: { PAGEFLOW_CHROMIUM_PATH: executablePath } } : {})
    try {
      expect(await t.renderer.available()).toBe(true)
      expect((await t.renderer.render(input(blankTemplate, { screenshot: true }))).screenshot!.length).toBeGreaterThan(1000)
      await expect(t.renderer.render(input(page({ js: `location.href = 'about:blank'` })))).rejects.toMatchObject({ code: 'invalid' })
      const [first] = childrenOf(process.pid, RENDERER)
      expect(first).toBeDefined()
      process.kill(first!, 'SIGKILL')
      expect((await t.renderer.render(input(blankTemplate))).overflow).toBe(0)
      const [second] = childrenOf(process.pid, RENDERER)
      const browsers = childrenOf(second!, '')
      expect(second).not.toBe(first)
      expect(browsers.length).toBeGreaterThan(0)
      await t.lifecycle.stop()
      for (const pid of [first!, second!, ...browsers]) await expect.poll(() => alive(pid), { timeout: 5000 }).toBe(false)
      await expect(t.renderer.render(input(blankTemplate))).rejects.toMatchObject({ code: 'network' })
    } finally {
      await t.cleanup()
    }
  })
})

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}
/** Only in the renderer's own command line. Chromium's has the word “renderer” too, and this process also runs browsers. */
const RENDERER = join('renderer', 'main.ts')
/** Direct child processes whose command line contains `text`. Windows can still list one that has ended. */
function childrenOf(pid: number, text: string): number[] {
  const out =
    process.platform === 'win32'
      ? execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}" | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`], { encoding: 'utf8' })
      : execFileSync('ps', ['-o', 'pid=,args=', '--ppid', String(pid)], { encoding: 'utf8' })
  return out
    .split('\n')
    .filter((line) => line.trim() && line.includes(text))
    .map((line) => parseInt(line, 10))
    .filter((id) => id > 0 && alive(id))
}

describe('without a browser', () => {
  it('knows nothing of the app’s settings, secrets and data', async () => {
    const { metafile } = await build({ entryPoints: [join(import.meta.dirname, 'main.ts')], bundle: true, write: false, platform: 'node', format: 'esm', packages: 'external', metafile: true })
    const own = Object.keys(metafile.inputs).map((path) => path.replace(/^.*src\//, ''))
    expect(own.filter((path) => !path.startsWith('renderer/')).sort()).toEqual(['log.ts', 'util.ts'])
  })

  it('says that the page checker isn’t available', async () => {
    const t = setup({ env: { PAGEFLOW_RENDERER_URL: 'http://127.0.0.1:9' } })
    expect(await t.renderer.available()).toBe(false)
    await expect(t.renderer.render(input(blankTemplate))).rejects.toMatchObject({ code: 'network', message: 'The page checker isn’t available right now. Try again in a few minutes.' })
    await t.cleanup()
  })
  it('uses the browser that was set, before looking for others', () => {
    expect(findChromium('/opt/my/chrome')).toBe('/opt/my/chrome')
  })
})
