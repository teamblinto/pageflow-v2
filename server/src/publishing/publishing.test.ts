import { createHash } from 'node:crypto'
import { ApiError, type PublishInput } from '@pageflow/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP, call, cookieFor, cookieFrom, PRIVATE, PUBLIC, request } from '../../test/helpers'
import { DAY, MINUTE } from '../util'
import { CLEAN, image, pdf, richTemplate, setupPages, type TestPages } from './testPages'

let t: TestPages
beforeEach(() => {
  t = setupPages()
})
afterEach(async () => {
  vi.useRealTimers()
  await t.cleanup()
})

const input = (slug: string, o: Partial<PublishInput> = {}): PublishInput => ({ slug, visibility: 'public', noindex: false, ...o })
const get = (url: string, o: Parameters<typeof request>[2] = {}) => request(t, url, o)
const location = async (url: string, o: Parameters<typeof request>[2] = {}) => (await get(url, o)).headers.get('location') ?? ''
/** Everything a visitor could compare. */
const seen = async (res: Response) => ({ status: res.status, headers: [...res.headers], body: await res.text() })
const actions = () => t.db.all<{ action: string }>('SELECT action FROM audit_log ORDER BY id').map((r) => r.action)
const later = (ms: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms })

describe('publishing', () => {
  it('checks the page, saves a copy and puts it online; later edits wait', async () => {
    const id = t.addProject({ slots: { 'hero.title': 'First words' } })
    expect(await call(t, t.member, 'publishing.get', id)).toBeNull()
    expect(await call(t, t.member, 'publishing.suggestSlug', id)).toBe('northwind-clinic')
    const link = await call(t, t.member, 'publishing.publish', id, input('northwind-clinic'))
    expect(t.renders.calls.map((r) => r.width)).toEqual([390, 1280])
    expect(link).toMatchObject({ displayUrl: 'preview.test/northwind-clinic', url: `${PUBLIC}/northwind-clinic`, hasChanges: false, live: { rev: 1, live: true, createdBy: t.member.userId } })

    t.edit(id, { 'hero.title': 'Second words' })
    expect((await call(t, t.member, 'publishing.get', id))?.hasChanges).toBe(true)
    expect(await (await get(link.url)).text()).toContain('First words')
    const second = await call(t, t.member, 'publishing.publish', id, input('northwind-clinic'))
    expect(await (await get(link.url)).text()).toContain('Second words')

    const back = await call(t, t.member, 'publishing.rollback', id, link.live!.id)
    expect(back.publications.map((p) => [p.id, p.live])).toEqual([
      [second.live!.id, false],
      [link.live!.id, true],
    ])
    expect(await (await get(link.url)).text()).toContain('First words')
    expect(actions()).toEqual(['page.published', 'page.published', 'page.rolled_back'])
  })

  it('refuses a page that is being built or that Chromium objects to', async () => {
    const building = t.addProject({ status: 'building' })
    await expect(call(t, t.member, 'publishing.publish', building, input('a'))).rejects.toMatchObject({ code: 'invalid', message: 'Wait for the build to finish.' })
    expect(t.renders.calls).toEqual([])
    const wide = t.addProject()
    t.renders.answer = () => ({ ...CLEAN, overflow: 40 })
    await expect(call(t, t.member, 'publishing.publish', wide, input('a'))).rejects.toMatchObject({ code: 'invalid', message: 'Fix the page checks before publishing.' })
    expect(t.db.all('SELECT * FROM page_links')).toEqual([])
  })

  it('publishes nothing without the renderer', async () => {
    const id = t.addProject()
    t.renders.answer = () => new ApiError('network', 'down')
    const error = await call(t, t.member, 'publishing.publish', id, input('a')).catch((e: unknown) => e as ApiError)
    expect(error).toMatchObject({ code: 'network', message: 'The page couldn’t be checked, so nothing was published. Try again in a few minutes.' })
    expect(t.db.all('SELECT * FROM publications')).toEqual([])
    expect((await get(`${PUBLIC}/a`)).status).toBe(404)
  })

  it('refuses when the page changes while it is being checked', async () => {
    const id = t.addProject()
    let edited = false
    t.renders.answer = () => {
      if (!edited) t.edit(id, { 'hero.title': 'Nobody has seen this' })
      edited = true
      return CLEAN
    }
    await expect(call(t, t.member, 'publishing.publish', id, input('a'))).rejects.toMatchObject({ code: 'conflict' })
    expect(t.db.all('SELECT * FROM publications')).toEqual([])
  })

  it('publishes nothing once the run was stopped or the member is gone', async () => {
    const id = t.addProject()
    const stop = new AbortController()
    t.renders.answer = () => {
      stop.abort()
      return CLEAN
    }
    await expect(t.publishing.publish({ ...t.member, signal: stop.signal }, id, input('a'))).rejects.toMatchObject({ code: 'conflict' })
    t.edit(id, { 'hero.title': 'Not checked yet' })
    t.renders.answer = () => {
      t.db.run('UPDATE users SET removed_at = ? WHERE id = ?', new Date().toISOString(), t.member.userId)
      return CLEAN
    }
    await expect(call(t, t.member, 'publishing.publish', id, input('a'))).rejects.toMatchObject({ code: 'forbidden' })
    expect([t.db.all('SELECT * FROM publications'), t.db.all('SELECT * FROM page_links'), actions()]).toEqual([[], [], []])
  })

  it('waits for a build that goes on after it was stopped, also when the page looked ready', async () => {
    const id = t.addProject()
    const at = new Date().toISOString()
    t.db.insert('threads', { id: 'th', kind: 'build', project_id: id, owner_id: t.member.userId, title: '', created_at: at, updated_at: at })
    const goOn = () => t.db.insert('runs', { id: 'run', thread_id: 'th', kind: 'build', status: 'queued', model_id: 'test', started_by: t.member.userId, started_at: at })
    t.renders.answer = () => {
      if (!t.db.one('SELECT 1 FROM runs')) goOn()
      return CLEAN
    }
    // Once while the page is being checked, and once before.
    for (let n = 0; n < 2; n++) await expect(call(t, t.member, 'publishing.publish', id, input('a'))).rejects.toMatchObject({ code: 'invalid', message: 'Wait for the build to finish.' })
    expect(t.db.all('SELECT * FROM publications')).toEqual([])
    t.db.run("UPDATE runs SET status = 'done'")
    expect((await call(t, t.member, 'publishing.publish', id, input('a'))).live?.rev).toBe(1)
  })

  it('never goes back to a version of another project', async () => {
    const [a, b] = [t.addProject(), t.addProject()]
    const other = await call(t, t.member, 'publishing.publish', a, input('a'))
    await call(t, t.member, 'publishing.publish', b, input('b'))
    await expect(call(t, t.member, 'publishing.rollback', b, other.live!.id)).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('links', () => {
  it('follows the rules and suggests one that is free', async () => {
    const id = t.addProject({ name: 'Crème & Brûlée!' })
    expect(await call(t, t.member, 'publishing.suggestSlug', id)).toBe('creme-and-brulee')
    const reasons = { '': 'Enter a link.', 'Up-Case': 'lowercase', 'a--b': 'single hyphens', '-a': 'single hyphens', _v: 'lowercase', 'robots.txt': 'lowercase', healthz: 'reserved', open: 'reserved', ['a'.repeat(61)]: '60 characters' }
    for (const [slug, reason] of Object.entries(reasons)) expect((await call(t, t.member, 'publishing.checkSlug', id, slug)).reason, slug).toContain(reason)

    const long = `${'x'.repeat(59)} y`
    const [first, second] = [t.addProject({ name: long }), t.addProject({ name: long })]
    await call(t, t.member, 'publishing.publish', first, input(await call(t, t.member, 'publishing.suggestSlug', first)))
    const next = await call(t, t.member, 'publishing.suggestSlug', second)
    expect(next).toMatch(/^x+-2$/)
    expect(await call(t, t.member, 'publishing.checkSlug', second, next)).toEqual({ ok: true, reason: null })
    expect(await call(t, t.member, 'publishing.suggestSlug', t.addProject({ name: 'Admin' }))).toBe('admin-2')
    expect(await call(t, t.member, 'publishing.suggestSlug', t.addProject({ name: '診療所' }))).toBe('landing-page')
  })

  it('gives a link to only one of two pages published at the same moment', async () => {
    const results = await Promise.allSettled([t.addProject(), t.addProject()].map((id) => call(t, t.member, 'publishing.publish', id, input('same'))))
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'invalid', fields: { slug: 'Another page uses this link.' } } })
    expect(t.db.all('SELECT * FROM publications')).toHaveLength(1)
  })

  it('redirects old links, keeps them reserved, and lets the project take one back', async () => {
    const [a, b] = [t.addProject(), t.addProject()]
    await call(t, t.member, 'publishing.publish', a, input('one'))
    await call(t, t.member, 'publishing.updateLink', a, { slug: 'two' })
    const res = await get(`${PUBLIC}/one?utm_source=mail`)
    expect([res.status, res.headers.get('location'), res.headers.get('cache-control')]).toEqual([302, `${PUBLIC}/two?utm_source=mail`, 'no-cache'])
    await expect(call(t, t.member, 'publishing.publish', b, input('one'))).rejects.toMatchObject({ code: 'invalid', fields: { slug: 'Another page uses this link.' } })
    await call(t, t.member, 'publishing.updateLink', a, { slug: 'one' })
    expect((await get(`${PUBLIC}/one`)).status).toBe(200)
    expect(await location(`${PUBLIC}/two`)).toBe(`${PUBLIC}/one`)
    expect(actions()).toEqual(['page.published', 'page.link_changed', 'page.link_changed'])
  })

  it('takes a deleted project offline in the same transaction, and keeps its link', async () => {
    const [a, b] = [t.addProject(), t.addProject()]
    const { live } = await call(t, t.member, 'publishing.publish', a, input('one'))
    t.db.tx(() => {
      t.db.run('UPDATE projects SET deleted_at = ? WHERE id = ?', new Date().toISOString(), a)
      expect(t.publishing.unpublish(t.member, a)).toMatchObject({ live: null })
    })
    expect((await get(`${PUBLIC}/one`)).status).toBe(404)
    expect((await get(`${PUBLIC}/_p/${live!.id}/styles.css`)).status).toBe(404)
    await expect(call(t, t.member, 'publishing.publish', b, input('one'))).rejects.toMatchObject({ code: 'invalid' })
    await expect(call(t, t.member, 'publishing.rollback', a, live!.id)).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('the public host', () => {
  const publishRich = async (slug = 'rich', letter = 'a') => {
    const id = t.addProject({ files: richTemplate, slots: { 'hero.image': { src: `/media/${image(letter)}`, alt: 'x' }, 'hero.link': { href: 'https://example.com/' } } })
    return { id, pub: (await call(t, t.member, 'publishing.publish', id, input(slug))).live!.id }
  }

  it('lets a page load its own files and nothing else', async () => {
    const { pub } = await publishRich()
    const res = await get(`${PUBLIC}/rich`)
    const html = await res.text()
    const base = `/_p/${pub}/`
    for (const part of [`href="${base}styles.css"`, `src="${base}script.js"`, `src="${base}media/${image('a')}"`]) expect(html).toContain(part)
    const policy = Object.fromEntries(
      res.headers
        .get('content-security-policy')!
        .split('; ')
        .map((d) => [d.split(' ')[0]!, d.split(' ').slice(1).join(' ')]),
    )
    const hash = createHash('sha256').update("document.documentElement.className = 'js'").digest('base64')
    expect(policy).toMatchObject({
      'default-src': "'none'",
      'script-src': `${PUBLIC}${base}script.js 'sha256-${hash}'`,
      'style-src': `'unsafe-inline' ${PUBLIC}${base}styles.css`,
      'img-src': `data: blob: ${PUBLIC}${base}media/`,
      'connect-src': "'none'",
      'worker-src': "'none'",
      'frame-src': "'none'",
      'frame-ancestors': "'none'",
      'base-uri': "'none'",
      'form-action': 'https://forms.example.com/send%3Ba https://other.example.com/x',
    })
    expect(policy).not.toHaveProperty('sandbox')
    expect(await (await get(`${PUBLIC}${base}styles.css`)).text()).toBe(richTemplate['styles.css'])
    expect(await (await get(`${PUBLIC}${base}script.js`)).text()).toBe(richTemplate['script.js'])
    const img = await get(`${PUBLIC}${base}media/${image('a')}`)
    expect([img.status, img.headers.get('content-type'), img.headers.get('x-content-type-options')]).toEqual([200, 'image/png', 'nosniff'])
  })

  it('allows no form posts when the page has no forms', async () => {
    await call(t, t.member, 'publishing.publish', t.addProject(), input('plain'))
    expect((await get(`${PUBLIC}/plain`)).headers.get('content-security-policy')).toContain("form-action 'none'")
  })

  it('keeps the files of each page apart', async () => {
    const [a, b] = [await publishRich('one', 'a'), await publishRich('two', 'b')]
    const status = async (pub: string, name: string) => (await get(`${PUBLIC}/_p/${pub}/media/${name}`)).status
    expect([await status(a.pub, image('a')), await status(b.pub, image('b'))]).toEqual([200, 200])
    const refused: [string, string][] = [[a.pub, image('b')], [b.pub, image('a')], [a.pub, image('c')], [a.pub, pdf], ['nope', image('a')], [a.pub, '..%2F..%2Fpageflow.db']]
    for (const [pub, name] of refused) expect(await status(pub, name), name).toBe(404)
  })

  it('asks browsers to check every time, and answers 304 only while the page is public', async () => {
    const { id, pub } = await publishRich()
    for (const path of ['/rich', `/_p/${pub}/styles.css`, `/_p/${pub}/script.js`, `/_p/${pub}/media/${image('a')}`]) {
      const first = await get(PUBLIC + path)
      const etag = first.headers.get('etag')!
      expect(first.headers.get('cache-control')).toBe('no-cache')
      const headers = { 'if-none-match': `"other", W/${etag}` }
      const again = await get(PUBLIC + path, { headers })
      expect([again.status, await again.text(), again.headers.get('etag')], path).toEqual([304, '', etag])
      await call(t, t.member, 'publishing.updateLink', id, { visibility: 'private' })
      expect((await get(PUBLIC + path, { headers })).status, path).toBe(404)
      await call(t, t.member, 'publishing.updateLink', id, { visibility: 'public' })
    }
  })

  it('says whether search engines may list a page, also to those with an old copy', async () => {
    const { id } = await publishRich()
    const first = await get(`${PUBLIC}/rich`)
    expect(first.headers.has('x-robots-tag')).toBe(false)
    await call(t, t.member, 'publishing.updateLink', id, { noindex: true })
    const second = await get(`${PUBLIC}/rich`, { headers: { 'if-none-match': first.headers.get('etag')! } })
    expect([second.status, second.headers.get('x-robots-tag')]).toEqual([200, 'noindex'])
    expect(await (await get(`${PUBLIC}/robots.txt`)).text()).toContain('User-agent')
  })

  it('shows exactly the same for missing, private, unpublished and deleted pages', async () => {
    const make = async (slug: string, o: Partial<PublishInput> = {}) => {
      const id = t.addProject()
      await call(t, t.member, 'publishing.publish', id, input(slug, o))
      return id
    }
    await make('secret', { visibility: 'private' })
    await call(t, t.member, 'publishing.unpublish', await make('offline'))
    t.db.run('UPDATE projects SET deleted_at = ? WHERE id = ?', new Date().toISOString(), await make('deleted'))
    const missing = await seen(await get(`${PUBLIC}/missing`))
    expect(missing.status).toBe(404)
    for (const path of ['/secret', '/secret/', '/offline', '/deleted', '/', '/Secret', '/a/b/c', '/_v/x.y/', '/open/secret', '/favicon.ico', '/_p/x/styles.css']) expect(await seen(await get(PUBLIC + path)), path).toEqual(missing)
    expect(await seen(await get(`${PUBLIC}/secret`, { cookie: cookieFor(t, t.owner) }))).toEqual(missing)
  })

  it('answers HEAD and a closing slash, refuses other methods and sets no cookies', async () => {
    await publishRich()
    const cookie = cookieFor(t, t.owner)
    const head = await get(`${PUBLIC}/rich`, { method: 'HEAD', cookie })
    expect([head.status, await head.text(), head.headers.getSetCookie()]).toEqual([200, '', []])
    const slash = await get(`${PUBLIC}/rich/`, { cookie })
    expect([slash.status, slash.headers.getSetCookie()]).toEqual([200, []])
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) expect((await get(`${PUBLIC}/rich`, { method })).status, method).toBe(404)
  })
})

describe('private pages', () => {
  const publishPrivate = async (slug = 'secret') => {
    const id = t.addProject({ files: richTemplate, slots: { 'hero.title': 'Only for us', 'hero.image': { src: `/media/${image('a')}`, alt: '' } } })
    const link = await call(t, t.member, 'publishing.publish', id, input(slug, { visibility: 'private', noindex: true }))
    return { id, link }
  }

  it('sends everyone to the app, whether the page exists or not', async () => {
    const { link } = await publishPrivate()
    expect(link).toMatchObject({ displayUrl: 'pf.test/secret', url: `${PRIVATE}/secret` })
    const [real, missing] = [await seen(await get(`${PRIVATE}/secret`)), await seen(await get(`${PRIVATE}/nothing`))]
    expect(real.headers).toContainEqual(['location', `${APP}/open/secret`])
    expect(JSON.stringify(real).replaceAll('secret', 'nothing')).toBe(JSON.stringify(missing))
  })

  it('tells someone who isn’t signed in nothing, and offers the way in', async () => {
    await publishPrivate()
    const [real, missing] = [await seen(await get(`${APP}/open/secret`)), await seen(await get(`${APP}/open/nothing`))]
    expect(real.status).toBe(404)
    expect(real.body).toContain('href="/sign-in?next=%2Fopen%2Fsecret"')
    expect(JSON.stringify(real).replaceAll('secret', 'nothing')).toBe(JSON.stringify(missing))
    const odd = await (await get(`${APP}/open/%22%3E%3Cscript%3Ealert(1)`)).text()
    expect(odd).toContain('href="/sign-in"')
    expect(odd).not.toContain('<script')
  })

  it('forwards a member to a signed page in a sandbox without an origin', async () => {
    const { link } = await publishPrivate()
    const url = await location(`${APP}/open/secret`, { as: t.member })
    expect(url).toMatch(/^https:\/\/pf\.test\/_v\/[\w-]+\.[\w-]+\/$/)
    const res = await get(url)
    const html = await res.text()
    expect([res.status, res.headers.get('cache-control'), res.headers.get('x-robots-tag'), res.headers.getSetCookie()]).toEqual([200, 'private, no-store', 'noindex', []])
    const csp = res.headers.get('content-security-policy')!
    const parts = ['sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox;', `script-src ${url}script.js`, `'unsafe-inline' ${url}styles.css`, `img-src data: blob: ${url}media/`, "connect-src 'none'", "form-action 'none'", "frame-ancestors 'none'"]
    for (const part of parts) expect(csp).toContain(part)
    expect(csp).not.toMatch(/allow-same-origin|'self'/)
    expect(html).toContain('Only for us')
    expect(html).not.toContain(link.live!.id)
    for (const [file, type] of [['styles.css', 'text/css'], ['script.js', 'text/javascript'], [`media/${image('a')}`, 'image/png']] as const) {
      expect(html).toContain(`"${new URL(url).pathname}${file}"`)
      const part = await get(url + file)
      expect([part.status, part.headers.get('content-type')!.split(';')[0], part.headers.get('access-control-allow-origin'), part.headers.get('cache-control')]).toEqual([200, type, '*', 'private, no-store'])
    }
    expect((await get(`${url}media/${image('b')}`)).status).toBe(404)
  })

  it('stops signed addresses at once when access ends', async () => {
    const { id, link } = await publishPrivate()
    const statuses = (url: string) => Promise.all(['', 'styles.css', 'script.js', `media/${image('a')}`].map(async (path) => (await get(url + path)).status))
    const [open, closed] = [Array(4).fill(200), Array(4).fill(404)]

    const member = await location(`${APP}/open/secret`, { as: t.member })
    expect(await statuses(member)).toEqual(open)
    await call(t, t.member, 'publishing.unpublish', id)
    expect(await statuses(member)).toEqual(closed)
    await call(t, t.member, 'publishing.rollback', id, link.live!.id)
    expect(await statuses(member)).toEqual(open)

    const share = await call(t, t.member, 'publishing.createShareLink', id, { label: ' ', days: 7 })
    expect(share.label).toBe('Share link')
    const shared = await location(share.url!)
    expect(await statuses(shared)).toEqual(open)
    await call(t, t.member, 'publishing.revokeShareLink', id, share.id)
    expect(await statuses(shared)).toEqual(closed)
    expect(await location(share.url!)).toBe(`${APP}/open/secret`)

    t.db.run('UPDATE users SET removed_at = ? WHERE id = ?', new Date().toISOString(), t.member.userId)
    expect(await statuses(member)).toEqual(closed)
    const owner = await location(`${APP}/open/secret`, { as: t.owner })
    expect(await statuses(owner)).toEqual(open)
    t.db.run('UPDATE projects SET deleted_at = ? WHERE id = ?', new Date().toISOString(), id)
    expect(await statuses(owner)).toEqual(closed)
    expect(actions()).toEqual(['page.published', 'page.unpublished', 'page.rolled_back', 'share_link.created', 'share_link.revoked'])
  })

  it('makes share links that expire, open one page only and can’t be read back', async () => {
    const { id } = await publishPrivate()
    const share = await call(t, t.member, 'publishing.createShareLink', id, { label: 'Client', days: 1 })
    const token = new URL(share.url!).searchParams.get('share')!
    expect(share.url).toBe(`${PRIVATE}/secret?share=${token}`)
    expect(token).toMatch(/^[\w-]{43}$/)
    const stored = [t.db.all('SELECT * FROM share_links'), t.db.all('SELECT * FROM audit_log'), await call(t, t.member, 'publishing.get', id)]
    expect(JSON.stringify(stored)).not.toContain(token)
    expect(await location(`${PRIVATE}/secret?share=${'x'.repeat(43)}`)).toBe(`${APP}/open/secret`)

    await call(t, t.member, 'publishing.publish', t.addProject(), input('other', { visibility: 'private' }))
    expect(await location(`${PRIVATE}/other?share=${token}`)).toBe(`${APP}/open/other`)
    await call(t, t.member, 'publishing.updateLink', id, { slug: 'renamed' })
    expect(await location(share.url!)).toContain(`${PRIVATE}/_v/`)

    // Five minutes before the link ends, the signed address gets only those five minutes.
    later(DAY - 5 * MINUTE)
    const signed = await location(share.url!)
    expect((await get(signed)).status).toBe(200)
    later(6 * MINUTE)
    expect(await location(signed)).toBe(`${PRIVATE}/renamed`)
    expect(await location(`${PRIVATE}/renamed`)).toBe(`${APP}/open/renamed`)
    expect(await location(share.url!)).toBe(`${APP}/open/secret`)
    for (const days of [0, 91, 1.5]) expect(() => t.publishing.createShareLink(t.member, id, { label: '', days })).toThrow('between 1 and 90')
  })

  it('ends signed addresses after ten minutes and leads members back to a new one', async () => {
    await publishPrivate()
    const url = await location(`${APP}/open/secret`, { as: t.member })
    later(9 * MINUTE)
    expect((await get(url)).status).toBe(200)
    later(2 * MINUTE)
    expect(await location(url)).toBe(`${PRIVATE}/secret`)
    expect((await get(`${url}styles.css`)).status).toBe(404)
    const forged = Buffer.from(JSON.stringify({ guest: { user: 'x' }, slug: '/evil.test' })).toString('base64url')
    expect((await get(`${PRIVATE}/_v/${forged}.x/`)).status).toBe(404)
  })

  describe('a guest who loads the page again after ten minutes', () => {
    const share = async () => {
      const { id } = await publishPrivate()
      const link = await call(t, t.member, 'publishing.createShareLink', id, { label: 'Client', days: 7 })
      const res = await get(link.url!)
      return { id, link, res, cookie: cookieFrom(res), signed: res.headers.get('location')! }
    }

    it('gets in with the cookie of the share link, for as long as that link works', async () => {
      const { id, link, res, cookie, signed } = await share()
      const token = new URL(link.url!).searchParams.get('share')!
      expect(res.headers.getSetCookie()).toEqual([`__Secure-pageflow-share=${token}; Path=/secret; Expires=${new Date(link.expiresAt).toUTCString()}; HttpOnly; Secure; SameSite=Lax`])
      expect((await get(link.url!, { method: 'HEAD' })).headers.get('location')).toContain(`${PRIVATE}/_v/`)
      expect((await get(signed)).headers.getSetCookie()).toEqual([])
      later(11 * MINUTE)
      expect(await location(signed)).toBe(`${PRIVATE}/secret`)
      const again = await location(`${PRIVATE}/secret`, { cookie })
      expect((await get(again)).status).toBe(200)

      // Without a share link that works, it is like a page that doesn't exist.
      const nothing = JSON.stringify(await seen(await get(`${PRIVATE}/nothing`)))
      const refused = async (with_: string) => expect(JSON.stringify(await seen(await get(`${PRIVATE}/secret`, { cookie: with_ }))).replaceAll('secret', 'nothing')).toBe(nothing)
      await refused('__Secure-pageflow-share=x')
      await call(t, t.member, 'publishing.publish', t.addProject(), input('other', { visibility: 'private' }))
      expect(await location(`${PRIVATE}/other`, { cookie })).toBe(`${APP}/open/other`)
      await call(t, t.member, 'publishing.revokeShareLink', id, link.id)
      await refused(cookie)
      expect((await get(again)).status).toBe(404)
    })

    it('not after the share link has expired', async () => {
      const { cookie } = await share()
      later(7 * DAY - MINUTE)
      expect(await location(`${PRIVATE}/secret`, { cookie })).toContain('/_v/')
      later(2 * MINUTE)
      const res = await get(`${PRIVATE}/secret`, { cookie })
      expect([res.headers.get('location'), res.headers.getSetCookie()]).toEqual([`${APP}/open/secret`, []])
    })

    it('also when the link was renamed and the page published again', async () => {
      const { id, cookie, signed } = await share()
      await call(t, t.member, 'publishing.publish', id, input('renamed', { visibility: 'private' }))
      const newer = await location(signed)
      expect((await get(newer)).status).toBe(200)
      later(11 * MINUTE)
      // Back to where the cookie is, which then moves to the new link.
      expect(await location(newer)).toBe(`${PRIVATE}/secret`)
      const res = await get(`${PRIVATE}/secret`, { cookie })
      expect(res.headers.getSetCookie()[0]).toContain('; Path=/renamed;')
      later(11 * MINUTE)
      expect(await location(res.headers.get('location')!)).toBe(`${PRIVATE}/renamed`)
      expect(await location(`${PRIVATE}/renamed`, { cookie: cookieFrom(res) })).toContain('/_v/')
    })
  })

  it('moves on to a newer copy without extra time, and to the public host when the page becomes public', async () => {
    const { id } = await publishPrivate()
    const url = await location(`${APP}/open/secret`, { as: t.member })
    later(6 * MINUTE)
    t.edit(id, { 'hero.title': 'Newer' })
    await call(t, t.member, 'publishing.publish', id, input('secret', { visibility: 'private' }))
    const next = await location(url)
    expect(await (await get(next)).text()).toContain('Newer')
    later(5 * MINUTE)
    expect((await get(next)).status).toBe(302)

    const fresh = await location(`${APP}/open/secret`, { as: t.member })
    await call(t, t.member, 'publishing.updateLink', id, { visibility: 'public', noindex: false })
    for (const address of [fresh, `${PRIVATE}/secret`, `${PRIVATE}/secret?share=x`, `${APP}/open/secret`]) expect(await location(address), address).toBe(`${PUBLIC}/secret`)
    expect((await get(`${fresh}styles.css`)).status).toBe(404)
    expect(actions().at(-1)).toBe('page.visibility_changed')
  })
})
