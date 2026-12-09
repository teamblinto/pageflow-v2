import * as http from 'node:http'
import * as net from 'node:net'
import * as zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { silentLogger } from '../log'
import { guardedFetch } from './fetch'
import { fetchPage, htmlToText } from './page'
import { addressProblem, createPolicy, type EgressPolicy } from './policy'
import { EgressProxy } from './proxy'
import { resolveTarget, type Resolver } from './resolve'

const site = (host: string) => ({ origin: `https://${host}`, host })
const policy = createPolicy({ app: site('pageflow.example.com'), public: site('preview.example.com'), private: site('pf.example.com') })
const dns = (table: Record<string, string[]>): Resolver => (host) => Promise.resolve(table[host] ?? [])
const listen = (server: net.Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port)))

describe('addresses', () => {
  test.each([
    '0.0.0.0', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.254', '127.0.0.1', '127.8.9.10', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.0.0.8', '192.0.2.10', '192.88.99.1', '192.168.1.1', '198.18.0.1', '198.51.100.7', '203.0.113.9', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::7f00:1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1',
    '64:ff9b::7f00:1', '64:ff9b::169.254.169.254', '64:ff9b:1::1', '2002:7f00:1::1', '2002:a9fe:a9fe::1', '2001::1', '2001:db8::1', '3fff::1', '100::1', 'not-an-ip', '',
  ])('%s is refused', (a) => expect(addressProblem(a)).not.toBeNull())
  test.each(['1.1.1.1', '93.184.215.14', '100.63.255.255', '172.15.255.255', '172.32.0.1', '198.20.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808', '2002:808:808::1'])('%s is public', (a) => expect(addressProblem(a)).toBeNull())
})

describe('names', () => {
  const resolve = (host: string, table: Record<string, string[]> = {}, port = 443) => resolveTarget(host, port, { policy, resolver: dns(table) })
  test.each([
    ['a name for a private address', 'rebind.example', { 'rebind.example': ['169.254.169.254'] }],
    ['a name with a public and a private address', 'mixed.example', { 'mixed.example': ['93.184.215.14', '10.0.0.5'] }],
    ['our own sites', 'PF.example.com.', { 'pf.example.com': ['1.1.1.1'] }],
    ['localhost', 'localhost', {}],
    ['names below localhost', 'pf.localhost', {}],
    ['names on the local network', 'metadata', { metadata: ['1.1.1.1'] }],
    ['an IPv6 address of this machine', '[::1]', {}],
  ])('refuses %s', async (_, host, table) => {
    await expect(resolve(host, table)).rejects.toMatchObject({ code: 'invalid', reason: 'blocked' })
  })
  test('refuses other ports', async () => {
    for (const port of [0, 22, 4310, 8080]) await expect(resolve('1.1.1.1', {}, port)).rejects.toMatchObject({ reason: 'blocked' })
  })
  test('pins a name to one checked address', async () => {
    let asked = 0
    // The second answer is what an attacker would like us to use.
    const resolver: Resolver = () => Promise.resolve(asked++ ? ['127.0.0.1'] : ['2606:4700:4700::1111', '1.1.1.1'])
    expect(await resolveTarget('ok.example', 443, { policy, resolver })).toEqual({ host: 'ok.example', port: 443, address: '1.1.1.1' })
    expect(asked).toBe(1)
  })
  test('says when there is no such name', async () => {
    await expect(resolve('none.example')).rejects.toMatchObject({ reason: 'dns_failed', message: 'none.example wasn’t found.' })
  })
})

describe('pages', () => {
  let port = 0
  const server = http.createServer((req, res) => {
    const html = (body: string | Buffer, headers = {}) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body)
    const go = (location: string) => res.writeHead(302, { location }).end()
    const pages: Record<string, () => unknown> = {
      '/page': () => html('<html><head><title>Hi &amp; bye</title><style>p{}</style></head><body><script>alert(1)</script><h1>Head</h1><p>One&nbsp;two &#8212; three</p><ul><li>a</li><li>b</li></ul></body></html>'),
      '/gzip': () => html(zlib.gzipSync('<p>packed</p>'), { 'content-encoding': 'gzip' }),
      '/bomb': () => html(zlib.gzipSync(Buffer.alloc(20_000_000)), { 'content-encoding': 'gzip' }),
      '/latin': () => res.writeHead(200, { 'content-type': 'text/html; charset=iso-8859-1' }).end(Buffer.from('<p>caf\xe9</p>', 'latin1')),
      '/binary': () => res.writeHead(200, { 'content-type': 'application/octet-stream' }).end('x'),
      '/moved': () => go('/page'),
      '/loop': () => go('/loop'),
      '/to-metadata': () => go('http://169.254.169.254/latest/meta-data/'),
      '/to-own': () => go(`http://pf.example.com:${port}/secret`),
      '/to-private-name': () => go(`http://rebind.example:${port}/`),
      '/to-file': () => go('file:///etc/passwd'),
      '/big': () => res.writeHead(200, { 'content-type': 'text/plain' }).end('x'.repeat(5000)),
      '/cut-off': () => {
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '100' }).write('half')
        setTimeout(() => res.destroy(), 20)
      },
      '/slow': () => undefined,
    }
    ;(pages[req.url ?? ''] ?? (() => res.writeHead(200, { 'content-type': 'text/plain' }).end(JSON.stringify(req.headers))))()
  })
  beforeAll(async () => void (port = await listen(server)))
  afterAll(() => {
    server.closeAllConnections()
    server.close()
  })

  /** The test server plays a public site. */
  const open: EgressPolicy = { ...policy, address: (a) => (a === '127.0.0.1' ? null : policy.address(a)), port: (p) => (p === port ? null : policy.port(p)) }
  const o = { policy: open, resolver: dns({ 'site.example': ['127.0.0.1'], 'rebind.example': ['10.1.2.3'] }), maxBytes: 4000, timeoutMs: 3000, accept: '*/*' }
  const at = (path: string) => `http://site.example:${port}${path}`

  test('become readable text', async () => {
    expect(await fetchPage(at('/moved'), o)).toEqual({ url: at('/page'), status: 200, title: 'Hi & bye', text: 'Head\n\nOne two — three\n\n• a\n\n• b', cut: false })
    expect((await fetchPage(at('/gzip'), o)).text).toBe('packed')
    expect((await fetchPage(at('/latin'), o)).text).toBe('café')
    expect(await fetchPage(at('/page'), { ...o, maxChars: 4 })).toMatchObject({ text: 'Head', cut: true })
  })
  test('are asked for without cookies or credentials', async () => {
    const headers = JSON.parse((await guardedFetch(at('/headers'), o)).body.toString()) as Record<string, string>
    expect(Object.keys(headers).sort()).toEqual(['accept', 'accept-encoding', 'connection', 'host', 'user-agent'])
  })
  test.each([
    ['/to-metadata', 'blocked'], ['/to-own', 'blocked'], ['/to-private-name', 'blocked'], ['/to-file', 'blocked'], ['/loop', 'too_many_redirects'],
    ['/big', 'too_large'], ['/bomb', 'too_large'], ['/cut-off', 'connect_failed'], ['/binary', 'not_a_page'],
  ])('%s: %s', async (path, reason) => {
    await expect(fetchPage(at(path), o)).rejects.toMatchObject({ reason })
  })
  test('have a time limit, and stop with the run', async () => {
    await expect(fetchPage(at('/slow'), { ...o, timeoutMs: 100 })).rejects.toMatchObject({ reason: 'timeout' })
    await expect(fetchPage(at('/slow'), { ...o, signal: AbortSignal.timeout(50) })).rejects.toMatchObject({ reason: 'connect_failed' })
  })
  test.each(['file:///etc/passwd', 'ftp://example.com/', 'data:text/plain,hi', 'http://user:pw@example.com/', 'example.com', ''])('%s can’t be opened', async (url) => {
    await expect(fetchPage(url, o)).rejects.toMatchObject({ code: 'invalid' })
  })
  test('on this machine are refused by the real policy', async () => {
    await expect(fetchPage(`http://127.0.0.1:${port}/page`, { policy })).rejects.toMatchObject({ reason: 'blocked' })
    await expect(fetchPage('http://127.0.0.1/page', { policy })).rejects.toMatchObject({ reason: 'blocked' })
  })
  test('with broken markup are read like a browser would', () => {
    const { title, text } = htmlToText(
      '<HTML><Head><TITLE>T &amp; <b>u</b></TITLE><style>x{}</style></HEAD><body><!-- c --><Script type="x">bad()</SCRIPT ><template><script>no()</script>gone</template><p>Kept <a href="/x">link</a></p><svg/><ul><li class="a">one<li>two</ul><p>tail',
    )
    expect(title).toBe('T & u')
    expect(text).toBe('Kept link\n\n• one\n• two\n\ntail')
  })
  test('made to be slow aren’t', () => {
    for (const unit of ['<!--', '<head>', '<script>', '<title>', '<a', '<p ', '<li ', '<div>', '</script x>', '&#', ' ']) {
      const began = performance.now()
      htmlToText(`<title>${unit.repeat(Math.ceil((3 * 1024 * 1024) / unit.length))}`)
      expect(performance.now() - began, unit).toBeLessThan(2000)
    }
  })
})

describe('the proxy', () => {
  const echo = net.createServer((socket) => socket.on('error', () => undefined).pipe(socket))
  let proxy: EgressProxy
  let url: URL
  beforeAll(async () => {
    const port = await listen(echo)
    proxy = new EgressProxy({ policy, log: silentLogger, resolver: dns({ 'api.example.org': ['1.1.1.1'], 'bad.example.org': ['10.0.0.1'], 'pf.example.com': ['1.1.1.1'] }), dial: () => net.connect(port, '127.0.0.1') })
    url = new URL(await proxy.urlFor('claude', ['example.org', 'pf.example.com', '127.0.0.1']))
  })
  afterAll(async () => {
    await proxy.stop()
    echo.close()
  })

  const connect = (authority: string, login: string | null = `${url.username}:${url.password}`) =>
    new Promise<{ status: number; socket: net.Socket }>((resolve, reject) => {
      const auth = login === null ? '' : `Proxy-Authorization: Basic ${Buffer.from(login).toString('base64')}\r\n`
      const socket = net.connect(Number(url.port), '127.0.0.1', () => socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${auth}\r\n`))
      socket.once('data', (d) => resolve({ status: Number(d.toString().split(' ')[1]), socket }))
      socket.on('error', reject)
    })
  const status = async (...args: Parameters<typeof connect>) => {
    const { status: s, socket } = await connect(...args)
    socket.destroy()
    return s
  }

  test('listens on this machine only', () => {
    expect(url.href).toMatch(/^http:\/\/claude:[\w-]{43}@127\.0\.0\.1:\d+\/$/)
  })
  test('tunnels to a host the program may use', async () => {
    const { status: s, socket } = await connect('api.example.org:443')
    expect(s).toBe(200)
    const answer = new Promise<string>((resolve) => socket.once('data', (d) => resolve(d.toString())))
    socket.write('ping')
    expect(await answer).toBe('ping')
    socket.destroy()
  })
  test('needs the program’s own password', async () => {
    const other = new URL(await proxy.urlFor('codex', ['example.net']))
    expect(await status('api.example.org:443', null)).toBe(407)
    expect(await status('api.example.org:443', 'claude:wrong')).toBe(407)
    expect(await status('api.example.org:443', `claude:${other.password}`)).toBe(407)
    expect(await status('api.example.org:443', `codex:${other.password}`)).toBe(403)
  })
  test.each(['example.com:443', 'notexample.org:443', 'api.example.org:22', 'api.example.org:80', 'bad.example.org:443', 'pf.example.com:443', '127.0.0.1:443', '169.254.169.254:443', '[::1]:443', 'nonsense'])('refuses %s', async (authority) => {
    expect(await status(authority)).toBe(403)
  })
  test('offers nothing but tunnels', async () => {
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => http.get({ host: '127.0.0.1', port: url.port, path: 'http://api.example.org/' }, resolve).on('error', reject))
    expect(res.statusCode).toBe(405)
    res.resume()
  })
})
