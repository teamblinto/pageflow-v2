import { ApiError, blankTemplate, type PageCheck, type PreviewSource } from '@pageflow/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP, call, PRIVATE, request } from '../../test/helpers'
import { CLEAN, image, pdf, richTemplate, setupPages, type TestPages } from '../publishing/testPages'
import { RENDER_MEDIA } from '../renderer'
import { MINUTE } from '../util'
import { HeldPages, RecentCache } from './cache'

let t: TestPages
beforeEach(() => {
  t = setupPages()
})
afterEach(async () => {
  vi.useRealTimers()
  await t.cleanup()
})
const create = (source: PreviewSource) => call(t, t.member, 'previews.create', source)
const open = async (url: string) => {
  const res = await request(t, url)
  return { status: res.status, headers: res.headers, html: await res.text() }
}

describe('preview addresses', () => {
  it('shows a saved revision on the private host, framed only by the app', async () => {
    const projectId = t.addProject({ slots: { 'hero.title': 'Saved words' } })
    t.edit(projectId, { 'hero.title': 'Later words' })
    const { url, expiresAt } = await create({ kind: 'project', projectId, rev: 1 })
    expect(url.startsWith(`${PRIVATE}/_v/`)).toBe(true)
    expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(10 * MINUTE)
    const page = await open(url)
    expect(page.html).toContain('Saved words')
    expect([page.headers.get('cache-control'), page.headers.get('x-robots-tag'), page.headers.getSetCookie()]).toEqual(['private, no-store', 'noindex', []])
    const csp = page.headers.get('content-security-policy')!
    for (const part of ['sandbox allow-scripts;', "default-src 'none'", "connect-src 'none'", "form-action 'none'", `img-src data: blob: ${url}media/`]) expect(csp).toContain(part)
    expect(csp.endsWith(`frame-ancestors ${APP}`)).toBe(true)
    expect((await open(url.replace(PRIVATE, APP))).html).not.toContain('Saved words')
  })

  it('shows versions, unsaved content and unsaved templates', async () => {
    const version = t.versionOf(t.addProject())
    const html = async (source: PreviewSource) => (await open((await create(source)).url)).html
    expect(await html({ kind: 'version', versionId: version.id })).toContain('Say what you offer')
    // Half-typed content may be too long or empty.
    const content = { ...version.sample, slots: { ...version.sample.slots, 'hero.title': '<script>evil()</script>'.repeat(20), 'hero.text': '' } }
    const typed = await html({ kind: 'version', versionId: version.id, content })
    expect(typed).toContain('&lt;script&gt;evil()')
    expect(typed).not.toContain('<script>evil()')
    expect(await html({ kind: 'files', files: { ...blankTemplate, 'styles.css': 'h1{color:hotpink}' } })).toContain('hotpink')
  })

  it('refuses HTML that is nested too deeply to read', async () => {
    await expect(create({ kind: 'files', files: { ...blankTemplate, 'index.html': '<div>'.repeat(60_000) } })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('serves only existing images that are on the page', async () => {
    const version = t.versionOf(t.addProject({ files: richTemplate }))
    const preview = async (src: string) => (await create({ kind: 'version', versionId: version.id, content: { ...version.sample, slots: { ...version.sample.slots, 'hero.image': { src, alt: '' } } } })).url
    const url = await preview(`/media/${image('a')}`)
    expect((await open(url)).html).toContain(`src="${url}media/${image('a')}"`)
    expect((await open(`${url}media/${image('a')}`)).status).toBe(200)
    for (const path of [`media/${image('b')}`, 'media/x.png', 'styles.css', 'script.js']) expect((await open(url + path)).status, path).toBe(404)
    expect((await open(`${await preview(`/media/${pdf}`)}media/${pdf}`)).status).toBe(404)
    expect((await open(await preview('https://evil.test/x.png'))).html).not.toContain('evil.test')
  })

  it('refuses what doesn’t exist, and stops when the page, the time or the person is gone', async () => {
    const projectId = t.addProject()
    const versionId = t.versionOf(projectId).id
    t.db.run('UPDATE template_versions SET project_id = ? WHERE id = ?', projectId, versionId)
    await expect(create({ kind: 'project', projectId, rev: 9 })).rejects.toMatchObject({ code: 'not_found' })
    await expect(create({ kind: 'version', versionId: 'nope' })).rejects.toMatchObject({ code: 'not_found' })

    const sources: PreviewSource[] = [{ kind: 'project', projectId, rev: 1 }, { kind: 'version', versionId }, { kind: 'files', files: blankTemplate }]
    const urls = await Promise.all(sources.map(async (source) => (await create(source)).url))
    const statuses = () => Promise.all(urls.map(async (url) => (await open(url)).status))
    expect(await statuses()).toEqual([200, 200, 200])
    expect((await open(urls[0]!.replace('/_v/', '/_v/x'))).status).toBe(404)

    t.db.run('UPDATE projects SET deleted_at = ?', new Date().toISOString())
    expect(await statuses()).toEqual([404, 404, 200])
    await expect(create({ kind: 'version', versionId })).rejects.toMatchObject({ code: 'not_found' })
    t.db.run('UPDATE projects SET deleted_at = NULL')

    const removed = t.db.one<{ removed_at: string | null }>('SELECT removed_at FROM users WHERE id = ?', t.member.userId)
    expect(removed?.removed_at).toBeNull()
    t.db.run('UPDATE users SET removed_at = ? WHERE id = ?', new Date().toISOString(), t.member.userId)
    expect(await statuses()).toEqual([404, 404, 404])
    t.db.run('UPDATE users SET removed_at = NULL')
    expect(await statuses()).toEqual([200, 200, 200])
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * MINUTE })
    expect(await statuses()).toEqual([404, 404, 404])
  })
})

describe('memory', () => {
  it('lets one person push out only their own pages, until all are full', () => {
    const pages = new HeldPages<string>({ perUser: { entries: 3, bytes: 100 }, bytes: 150 })
    const quiet = pages.add('quiet', 'q', 10, 1000)
    const busy = Array.from({ length: 5 }, (_, i) => pages.add('busy', `b${i}`, 20, 1000))
    expect(busy.map((id) => pages.get(id))).toEqual([null, null, 'b2', 'b3', 'b4'])
    expect(pages.get(quiet)).toBe('q')
    // Too large for one person, but the page someone just asked for is always there.
    const large = pages.add('third', 'large', 140, 1000)
    expect([pages.get(large), pages.get(quiet), pages.get(busy[4]!)]).toEqual(['large', 'q', null])
  })

  it('keeps results that are in use', () => {
    const cache = new RecentCache<string>(2, 100, (v) => v.length)
    const made: string[] = []
    for (const key of ['a', 'b', 'a', 'c', 'a', 'b'])
      cache.get(key, () => {
        made.push(key)
        return key
      })
    expect(made).toEqual(['a', 'b', 'c', 'b'])
  })
})

describe('page checks', () => {
  const row = (id: string) => {
    const r = t.db.one<{ checked_rev: number; checks: string }>('SELECT checked_rev, checks FROM projects WHERE id = ?', id)!
    return { rev: r.checked_rev, checks: JSON.parse(r.checks) as PageCheck[] }
  }

  it('looks at both widths and says in plain words what is wrong', async () => {
    const id = t.addProject({ files: richTemplate, slots: { 'hero.image': { src: `/media/${image('a')}`, alt: '' } } })
    t.renders.answer = (input) => ({ ...CLEAN, overflow: input.width === 390 ? 25 : 1, overflowSection: 'hero', brokenImages: [{ src: RENDER_MEDIA + image('a'), section: 'hero' }], scriptErrors: ['x is not defined'] })
    await t.previews.ensureChecked(id)
    expect(row(id)).toEqual({
      rev: 1,
      checks: [
        { id: 'browser:overflow:390', severity: 'error', message: 'Hero is wider than the screen on phones.', slot: null },
        { id: 'browser:image:hero.image', severity: 'error', message: 'Hero: main picture doesn’t load.', slot: 'hero.image' },
        { id: 'browser:script', severity: 'warning', message: 'The template’s script has an error: x is not defined', slot: null },
      ],
    })
    expect(t.renders.calls.map((c) => [c.width, c.media.map((m) => m.name)])).toEqual([
      [390, [image('a')]],
      [1280, [image('a')]],
    ])
    await t.previews.ensureChecked(id)
    expect(t.renders.calls).toHaveLength(2)
  })

  it('records a page that can’t be shown, but not a renderer that can’t be reached', async () => {
    const id = t.addProject()
    t.renders.answer = () => new ApiError('network', 'down')
    await expect(t.previews.ensureChecked(id)).rejects.toMatchObject({ code: 'network' })
    expect(row(id)).toEqual({ rev: 0, checks: [] })
    t.renders.answer = () => new ApiError('invalid', 'The page stops responding.')
    await t.previews.ensureChecked(id)
    expect(row(id).checks).toEqual([{ id: 'browser:page', severity: 'error', message: 'The page stops responding.', slot: null }])
  })

  it('shares one check between callers and ends with the newest revision', async () => {
    const id = t.addProject()
    let calls = 0
    t.renders.answer = async () => {
      if (calls++ === 0) t.edit(id, { 'hero.title': 'Newer' })
      await new Promise((resolve) => setTimeout(resolve, 5))
      return CLEAN
    }
    await Promise.all([t.previews.ensureChecked(id), t.previews.ensureChecked(id)])
    expect(row(id).rev).toBe(2)
    expect(calls).toBe(4)
  })

  it('checks once after several quick writes and never throws', async () => {
    const id = t.addProject()
    for (let i = 0; i < 5; i++) {
      t.edit(id, { 'hero.title': `Edit ${i}` })
      t.previews.checkSoon(id)
    }
    t.previews.checkSoon('missing')
    await expect.poll(() => row(id).rev, { timeout: 5000 }).toBe(6)
    expect(t.renders.calls).toHaveLength(2)
    t.renders.answer = () => new Error('boom')
    t.edit(id, { 'hero.title': 'x' })
    t.previews.checkSoon(id)
    await expect.poll(() => t.renders.calls.length, { timeout: 5000 }).toBe(3)
  })

  it('catches up after a restart, except on pages that are being built', async () => {
    const [a, b, building] = [t.addProject(), t.addProject(), t.addProject({ status: 'building' })]
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    await t.lifecycle.start()
    vi.advanceTimersByTime(10_000)
    vi.useRealTimers()
    await expect.poll(() => [row(a).rev, row(b).rev]).toEqual([1, 1])
    expect(row(building).rev).toBe(0)
  })

  it('gives the AI a picture', async () => {
    const version = t.versionOf(t.addProject())
    const png = new Uint8Array([1, 2, 3])
    t.renders.answer = (input) => ({ ...CLEAN, screenshot: input.screenshot ? png : null })
    expect(await t.previews.screenshot({ files: version.files, content: version.sample }, 50)).toBe(png)
    expect(t.renders.calls[0]).toMatchObject({ width: 320, screenshot: true })
  })
})
