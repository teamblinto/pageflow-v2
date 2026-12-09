import { readdirSync } from 'node:fs'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMailer } from '.'
import { tempDir, testConfig } from '../../test/helpers'
import { createLogger, silentLogger } from '../log'
import { Lifecycle } from '../ops/lifecycle'
import type { Services } from '../services'
import { Inbox, type InboxMessage } from './inbox'
import { createSmtp, type Transport } from './smtp'
import { inviteEmail, resetEmail } from './templates'

let dir: string
const cleanups: (() => void | Promise<void>)[] = []
beforeEach(() => {
  const temp = tempDir()
  dir = temp.dir
  cleanups.push(temp.remove)
})
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean()
})

const mail = (n: number | string = 1) => ({ to: 'new@pageflow.test', subject: `Email ${n}`, text: 'Hello', html: '<p>Hello</p>' })
const EVIL = '<img src=x onerror=alert(1)>"\'&'

describe('what emails say', () => {
  it('escapes names and has the link in both versions', () => {
    const url = 'https://pageflow.test/invite/abc?a=1&b=2'
    const invite = inviteEmail({ url, invitedByName: EVIL, workspaceName: '<b>Studio</b>' })
    expect(invite.html).not.toMatch(/<img|<b>/)
    expect(invite.html).toContain('href="https://pageflow.test/invite/abc?a=1&amp;b=2"')
    expect(invite.text).toContain(url)
    const reset = resetEmail({ url, email: '<i>@x.test' })
    expect(reset.html).not.toContain('<i>')
    expect(reset.text).toContain(url)
  })
})

describe('the local inbox', () => {
  const open = (port = 0, log = silentLogger) => {
    const inbox = new Inbox({ dir: join(dir, 'inbox'), host: '127.0.0.1', port, log })
    cleanups.push(() => inbox.stop())
    return inbox
  }
  const get = (inbox: Inbox, path: string, host = 'localhost:4325') => inbox.app.request(`http://localhost${path}`, { headers: { host } })

  it('lists emails with the newest first, as a page and as JSON', async () => {
    const inbox = open()
    expect(await (await get(inbox, '/')).text()).toContain('No emails yet.')
    for (const n of [1, 2, 3]) await inbox.save(mail(n))
    const messages = (await (await get(inbox, '/api/messages')).json()) as InboxMessage[]
    expect(messages.map((m) => m.subject)).toEqual(['Email 3', 'Email 2', 'Email 1'])
    expect(messages[0]).toMatchObject(mail(3))
    expect(await (await get(inbox, '/')).text()).toContain(`href="/messages/${messages[0]!.id}"`)
  })

  it('runs nothing that is in an email', async () => {
    const inbox = open()
    await inbox.save({ to: EVIL, subject: EVIL, text: EVIL, html: `"></iframe><script>alert(1)</script>${EVIL}` })
    const [message] = await inbox.list()
    for (const path of ['/', `/messages/${message!.id}`]) {
      const res = await get(inbox, path)
      const html = await res.text()
      expect(html).not.toMatch(/<script|<img/)
      expect(html.match(/<\/iframe>/g)?.length ?? 0).toBe(path === '/' ? 0 : 1)
      expect(res.headers.get('content-security-policy')).toMatch(/^default-src 'none'; style-src 'unsafe-inline';/)
    }
    const page = await (await get(inbox, `/messages/${message!.id}`)).text()
    expect(/sandbox="([^"]*)"/.exec(page)![1]).not.toMatch(/allow-(scripts|same-origin|forms|top)/)
  })

  it('answers only to local names and only for its own files', async () => {
    const inbox = open()
    for (const host of ['localhost', 'LOCALHOST:9', '127.0.0.1:4325']) expect((await get(inbox, '/', host)).status, host).toBe(200)
    for (const host of ['evil.test', 'localhost.evil.test', '127.0.0.1.evil.test', 'evil.test:4325', '']) expect((await get(inbox, '/api/messages', host)).status, host).toBe(421)
    for (const id of ['..%2F..%2Fpageflow.db', '..%5C..%5Cpageflow.db', '1234567890123-aaaaaaaaaaaa']) expect((await get(inbox, `/messages/${id}`)).status, id).toBe(404)
  })

  it('keeps the newest 200', async () => {
    const inbox = open()
    for (let n = 1; n <= 203; n++) await inbox.save(mail(n))
    const subjects = (await inbox.list()).map((m) => m.subject)
    expect([subjects.length, subjects[0], subjects.at(-1)]).toEqual([200, 'Email 203', 'Email 4'])
    expect(readdirSync(join(dir, 'inbox'))).toHaveLength(200)
  })

  it('starts and stops with the app, and a busy port is only a warning', async () => {
    const lines: string[] = []
    const log = createLogger({ write: (line) => lines.push(line) })
    const first = open()
    await first.start()
    const { port } = first
    expect((await fetch(`http://127.0.0.1:${port}/api/messages`)).status).toBe(200)

    const lifecycle = new Lifecycle(log)
    const config = testConfig(dir, { PAGEFLOW_INBOX_PORT: String(port) })
    const mailer = createMailer({ config, log, lifecycle } as Services)
    await lifecycle.start()
    expect(lines.join()).toContain(`port ${port} is in use. Set PAGEFLOW_INBOX_PORT to another one`)
    await mailer.send(mail())
    expect(readdirSync(join(config.dataDir, 'inbox'))).toHaveLength(1)
    await lifecycle.stop()
    await first.stop()
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow()
  })
})

describe('SMTP', () => {
  const config = { kind: 'smtp', host: '127.0.0.1', port: 587, secure: false, user: 'me', password: 'smtp-password', from: 'Pageflow <hello@pageflow.test>' } as const
  const ORIGIN = 'https://pageflow.test'
  const sender = (sendMail: Transport['sendMail']) => createSmtp(config, ORIGIN, { transport: { sendMail }, retryMs: 0 })

  it('tries once more after a hiccup, and not after a final answer', async () => {
    const sendMail = vi.fn<Transport['sendMail']>().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({})
    await sender(sendMail)(mail())
    expect(sendMail).toHaveBeenCalledTimes(2)
    expect(sendMail.mock.lastCall![0]).toMatchObject({ from: config.from, to: { name: '', address: 'new@pageflow.test' }, subject: 'Email 1' })
    for (const [error, tries] of [[{ responseCode: 550 }, 1], [{ code: 'EAUTH', responseCode: 535 }, 1], [{ responseCode: 451 }, 2]] as const) {
      const failing = vi.fn<Transport['sendMail']>().mockRejectedValue(Object.assign(new Error('no'), error))
      await expect(sender(failing)(mail())).rejects.toThrow('no')
      expect(failing).toHaveBeenCalledTimes(tries)
    }
  })

  it('sends neither the password nor the email without encryption', async () => {
    const heard: string[] = []
    const server = createServer((socket) => {
      socket.on('error', () => undefined)
      socket.write('220 plain ESMTP\r\n')
      socket.on('data', (data) => {
        heard.push(data.toString())
        socket.write(data.toString().startsWith('EHLO') ? '250-plain\r\n250 AUTH PLAIN LOGIN\r\n' : '502 no\r\n')
      })
    })
    await once(server.listen(0, '127.0.0.1'), 'listening')
    cleanups.push(() => void server.close())
    const send = createSmtp({ ...config, port: (server.address() as AddressInfo).port }, ORIGIN, { retryMs: 0 })
    await expect(send(mail())).rejects.toThrow()
    expect(heard.join()).toContain('EHLO pageflow.test')
    expect(heard.join()).not.toMatch(/AUTH|MAIL FROM|Hello/)
  })
})
