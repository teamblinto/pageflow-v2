import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import type { Answers, FileAnswer, FormField } from '@pageflow/shared'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP, call, PRIVATE, PUBLIC, request, setup, type TestContext } from '../../test/helpers'
import { addUpload, cleanFileName, cleanUploads } from '../forms/uploads'
import type { Actor } from '../http/context'
import { isoIn, newId, nowIso, sha256 } from '../util'
import { cleanMedia } from './store'

const DAYS = 86_400_000
const picture = (color: string, width = 60, height = 40) => sharp({ create: { width, height, channels: 3, background: color } })
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')

let t: TestContext
beforeEach(() => {
  t = setup({ env: { NODE_ENV: 'test', PAGEFLOW_RATE_LIMIT_SCALE: '1000' } })
})
afterEach(() => t.cleanup())

const pathOf = (name: string) => join(t.config.dataDir, 'media', name)
const stored = () => (existsSync(pathOf('')) ? readdirSync(pathOf('')) : [])
const save = (data: Uint8Array, o: { source?: 'member' | 'form'; pdf?: boolean } = {}) => t.media.save({ data, source: o.source ?? 'member', userId: null, pdf: o.pdf ?? false })
const refused = (code: string, message?: string | RegExp) => expect.objectContaining({ code, ...(message ? { message: expect.stringMatching(message) as string } : {}) }) as Error

function post(path: string, data: Uint8Array, o: { name?: string; type?: string; as?: Actor; headers?: Record<string, string>; field?: string; ip?: string; on?: TestContext } = {}) {
  const body = new FormData()
  body.append(o.field ?? 'file', new File([new Uint8Array(data)], o.name ?? 'logo.png', { type: o.type ?? 'image/png' }))
  return request(o.on ?? t, `${APP}${path}`, { method: 'POST', body, as: o.as ?? null, ...(o.headers && { headers: o.headers }), ...(o.ip && { ip: o.ip }) })
}
const codeOf = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code

async function openForm(on = t, fields: Partial<FormField>[] = [{ id: 'logo', type: 'file' }, { id: 'more', type: 'file' }]) {
  const form = await call(on, on.member, 'forms.create')
  const draft = { ...form.draft, title: 'Brief', fields: fields.map((f): FormField => ({ id: 'a', type: 'short_text', label: 'Question', help: '', required: false, ...f })) }
  await call(on, on.member, 'forms.saveDraft', { formId: form.id, rev: form.rev, draft })
  return call(on, on.member, 'forms.publish', form.id)
}
type Open = Awaited<ReturnType<typeof openForm>>
async function upload(form: Open, data: Uint8Array, name = 'logo.png'): Promise<FileAnswer> {
  const res = await post(`/api/upload/form/${form.publicId}`, data, { name })
  expect(res.status).toBe(200)
  return (await res.json()) as FileAnswer
}
const submit = (form: Open, answers: Answers, key = newId('key')) => call(t, null, 'publicForms.submit', { publicId: form.publicId, versionId: form.live!.id, key, answers, trap: '' })
const nameIn = (url: string) => url.replace(/^\/media\/|#.*$/g, '')

describe('storing', () => {
  it('keeps only pixels: no location, upright, and nothing behind the image', async () => {
    const jpeg = await picture('red').withExif({ IFD0: { Copyright: 'SECRET-PLACE' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer()
    expect(jpeg.includes('SECRET-PLACE')).toBe(true)
    const file = await save(Buffer.concat([jpeg, Buffer.from('<script>alert(1)</script>PK\x03\x04')]))
    expect(file).toMatchObject({ mime: 'image/jpeg', width: 40, height: 60, url: `/media/${file.name}` })
    const data = Buffer.from(await t.media.read(file.name))
    expect(file.name).toBe(`${sha256(data)}.jpg`)
    expect(file.bytes).toBe(data.length)
    expect(data.includes('SECRET-PLACE') || data.includes('<script>')).toBe(false)
    expect((await sharp(data).metadata()).exif).toBeUndefined()
  })

  it('keeps transparency and animation, and turns AVIF into WebP', async () => {
    const clear = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } }).png().toBuffer()
    const png = await save(clear)
    expect(png.mime).toBe('image/png')
    expect((await sharp(await t.media.read(png.name)).stats()).isOpaque).toBe(false)
    const frames = await Promise.all(['red', 'blue', 'lime'].map((c) => picture(c, 20, 10).png().toBuffer()))
    for (const format of ['gif', 'webp'] as const) {
      const file = await save(await sharp(frames, { join: { animated: true } })[format]({ delay: [100, 100, 100] }).toBuffer())
      expect(file).toMatchObject({ mime: `image/${format}`, width: 20, height: 10 })
      expect((await sharp(await t.media.read(file.name)).metadata()).pages).toBe(3)
    }
    expect((await save(await picture('red').avif().toBuffer())).mime).toBe('image/webp')
  })

  it('makes huge images smaller', async () => {
    expect(await save(await picture('red', 6000, 1500).png().toBuffer())).toMatchObject({ width: 4096, height: 1024 })
  })

  it('stores the same image once, also when it arrives twice at the same time', async () => {
    const png = await picture('red').png().toBuffer()
    const [a, b] = await Promise.all([save(png, { source: 'form', pdf: true }), save(png)])
    expect(a).toEqual(b)
    expect(stored()).toEqual([a.name])
    expect(t.db.all('SELECT source FROM media')).toEqual([{ source: 'member' }])
  })

  it('refuses anything that isn’t what it seems', async () => {
    const png = await picture('red').png().toBuffer()
    const bomb = Buffer.from(png)
    bomb.writeUInt32BE(60_000, 16)
    bomb.writeUInt32BE(60_000, 20)
    bomb.writeUInt32BE(crc32(bomb.subarray(12, 29)), 29)
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')
    const cases: [string, Uint8Array, RegExp][] = [
      ['empty', Buffer.alloc(0), /empty/],
      ['svg', svg, /^Use a/],
      ['html', Buffer.from('<!doctype html><script>1</script>'), /^Use a/],
      ['only a png header', Buffer.concat([png.subarray(0, 8), svg]), /couldn’t be read/],
      ['only a gif header', Buffer.from('GIF89a/*<script>*/=1'), /couldn’t be read/],
      ['cut off', png.subarray(0, png.length - 40), /couldn’t be read/],
      ['bomb', bomb, /too many pixels/],
      ['too large', Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)]), /up to 5 MB/],
    ]
    for (const pdf of [true, false]) for (const [what, data, message] of cases) await expect(save(data, { pdf }), what).rejects.toEqual(refused('invalid', message))
    await expect(save(PDF)).rejects.toEqual(refused('invalid', /^Use a/))
    await expect(save(Buffer.from('%PDF-1.4 <script>'), { pdf: true })).rejects.toEqual(refused('invalid', /PDF couldn’t be read/))
    expect(stored()).toEqual([])
    expect(t.db.all('SELECT * FROM media')).toEqual([])
  })

  it('keeps a long animation as a still image', async () => {
    const frames = sharp({ create: { width: 2000, height: 2000 * 6, channels: 3, background: 'red' } })
    const raw = await frames.raw().toBuffer()
    for (let i = 0; i < 6; i++) raw[i * 2000 * 2000 * 3] = i * 40
    const gif = await sharp(raw, { raw: { width: 2000, height: 12_000, channels: 3, pageHeight: 2000 } }).gif().toBuffer()
    expect((await sharp(gif).metadata()).pages).toBe(6)
    const file = await save(gif)
    expect(file).toMatchObject({ width: 2000, height: 2000 })
    expect((await sharp(await t.media.read(file.name)).metadata()).pages ?? 1).toBe(1)
  })

  it('stops before the disk is full', async () => {
    const full = setup({ env: { PAGEFLOW_DISK_MIN_FREE_MB: '999999999' } })
    await expect(full.media.save({ data: await picture('red').png().toBuffer(), source: 'member', userId: null, pdf: false })).rejects.toEqual(refused('network', /disk space/))
    await full.cleanup()
  })
})

describe('serving', () => {
  it('shows images to members only, locked down and cached', async () => {
    const res = await post('/api/upload/media', await picture('red').png().toBuffer(), { as: t.member })
    const { url } = (await res.json()) as { url: string }
    expect(url).toMatch(/^\/media\/[0-9a-f]{64}\.png$/)
    expect((await request(t, APP + url)).status).toBe(401)
    for (const host of [PUBLIC, PRIVATE]) expect((await request(t, host + url, { as: t.member }).catch(() => null))?.status).not.toBe(200)
    const image = await request(t, APP + url, { as: t.member })
    expect(image.status).toBe(200)
    expect(Object.fromEntries(image.headers)).toMatchObject({
      'content-type': 'image/png',
      'content-disposition': 'inline',
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=31536000, immutable',
    })
    const again = await request(t, APP + url, { as: t.member, headers: { 'if-none-match': `W/${image.headers.get('etag')!}` } })
    expect(again.status).toBe(304)
    expect(await again.text()).toBe('')
    expect((await request(t, APP + url, { headers: { 'if-none-match': '*' } })).status).toBe(401)
  })

  it('only downloads PDFs', async () => {
    const { url } = await save(PDF, { pdf: true })
    const res = await request(t, APP + url, { as: t.member })
    expect(res.headers.get('content-disposition')).toBe('attachment')
    expect(Buffer.from(await res.arrayBuffer()).equals(PDF)).toBe(true)
  })

  it('never leaves its folder', async () => {
    const { name } = await save(await picture('red').png().toBuffer())
    for (const path of ['..%2fpageflow.db', '..%5cpageflow.db', `.%2f${name}`, `${name}%00`, `${name}%0a`, name.toUpperCase(), `${name}.svg`, `${'0'.repeat(64)}.png`, 'x', '__proto__'])
      expect((await request(t, `${APP}/media/${path}`, { as: t.member })).status, path).toBe(404)
    expect(t.media.find('../pageflow.db')).toBeNull()
    await expect(t.media.read('../pageflow.db')).rejects.toEqual(refused('not_found'))
  })
})

describe('uploading', () => {
  it('needs a session, our own page and one file of a sensible size', async () => {
    const png = await picture('red').png().toBuffer()
    expect((await post('/api/upload/media', png)).status).toBe(401)
    expect((await post('/api/upload/media', png, { as: t.member, headers: { origin: PUBLIC } })).status).toBe(403)
    expect((await post('/api/upload/media', png, { as: t.member, field: 'other' })).status).toBe(422)
    expect((await request(t, `${APP}/api/upload/media`, { method: 'POST', as: t.member, body: '{}' })).status).toBe(422)
    const huge = await post('/api/upload/media', Buffer.alloc(6 * 1024 * 1024), { as: t.member })
    expect(await huge.json()).toEqual({ error: { code: 'invalid', message: 'Images can be up to 5 MB.', fields: {} } })
  })

  it('stops reading a body that never ends', async () => {
    let sent = 0
    const body = new ReadableStream({
      pull: (c) => {
        sent += 1024 * 1024
        c.enqueue(new Uint8Array(1024 * 1024))
      },
    })
    const env = { incoming: { socket: { remoteAddress: '10.0.0.9' } } } as never
    const form = await openForm()
    const res = await t.app.request(`${APP}/api/upload/form/${form.publicId}`, { method: 'POST', body, duplex: 'half', headers: { host: new URL(APP).host, origin: APP, 'content-type': 'multipart/form-data; boundary=x' } } as RequestInit, env)
    expect(res.status).toBe(422)
    expect(sent).toBeLessThan(9 * 1024 * 1024)
  })

  it('takes visitors’ files only for an open form that asks for them', async () => {
    const png = await picture('red').png().toBuffer()
    const send = async (publicId: string) => codeOf(await post(`/api/upload/form/${publicId}`, png))
    const form = await openForm()
    expect(await send('nothing')).toBe('not_found')
    expect(await send(form.id)).toBe('not_found')
    expect(await send((await openForm(t, [{ id: 'a' }])).publicId)).toBe('invalid')
    await call(t, t.member, 'forms.setOpen', form.id, false)
    expect(await send(form.publicId)).toBe('expired')
    await call(t, t.member, 'forms.remove', form.id)
    expect(await send(form.publicId)).toBe('not_found')
    expect(stored()).toEqual([])
  })

  it('limits visitors by address and each form by what is waiting', async () => {
    const strict = setup()
    const form = await openForm(strict)
    const path = `/api/upload/form/${form.publicId}`
    const codes = []
    // One IPv6 network counts as one address.
    for (let i = 0; i < 31; i++) codes.push((await post(path, Buffer.from('x'), { on: strict, ip: `2001:db8:1:2::${i}` })).status)
    expect(codes.slice(29)).toEqual([422, 429])
    const { name } = await strict.media.save({ data: PDF, source: 'form', userId: null, pdf: true })
    for (let i = 0; i < 500; i++) strict.db.insert('form_uploads', { id: `up_${i}`, form_id: form.id, submission_id: null, media_name: name, file_name: 'a.pdf', created_at: nowIso() })
    expect(await codeOf(await post(path, PDF, { on: strict, ip: '10.0.0.6' }))).toBe('rate_limited')
    await strict.cleanup()
  })

  it.each([['small', PDF, 100], ['large', Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024 - PDF.length)]), 30]])('leaves room for others when one network keeps adding %s files', async (_size, data, daily) => {
    const strict = setup()
    const form = await openForm(strict)
    const add = (i: number) => addUpload(strict, form.publicId, { name: 'a.pdf', data, ip: `2001:db8:1:2::${i}` })
    for (let i = 0; i < daily; i++) await add(i)
    for (let i = 0; i < 5; i++) await expect(add(i)).rejects.toEqual(refused('rate_limited', /your network today/))
    expect(strict.db.one('SELECT count(*) AS n FROM form_uploads')).toEqual({ n: daily })
    expect((await post(`/api/upload/form/${form.publicId}`, PDF, { on: strict, ip: '2001:db8:1:3::1' })).status).toBe(200)
    await strict.cleanup()
  })

  it('counts what an image takes on disk, not only what was sent', async () => {
    const strict = setup()
    const form = await openForm(strict)
    const { name } = await strict.media.save({ data: PDF, source: 'form', userId: null, pdf: true })
    vi.spyOn(strict.media, 'save').mockResolvedValue({ name, url: '', mime: 'image/jpeg', bytes: 50 * 1024 * 1024, width: 1, height: 1 })
    const add = () => addUpload(strict, form.publicId, { name: 'a.jpg', data: Buffer.alloc(1000), ip: '10.0.0.5' })
    for (let i = 0; i < 3; i++) await add()
    await expect(add()).rejects.toEqual(refused('rate_limited', /your network today/))
    await strict.cleanup()
  })

  it('doesn’t let visitors’ images hold up members, and asks visitors to wait when there are too many', async () => {
    const noise = sharp({ create: { width: 700, height: 700, channels: 3, background: 'red', noise: { type: 'gaussian', mean: 128, sigma: 40 } } })
    const large = await noise.png().toBuffer()
    const small = await picture('blue', 10, 10).png().toBuffer()
    const done: string[] = []
    const visitors = Array.from({ length: 24 }, () => save(large, { source: 'form', pdf: true }).then(() => done.push('visitor')))
    const results = Promise.allSettled(visitors)
    await save(small)
    // Behind all of them, this would be 21.
    expect(done.length).toBeLessThan(10)
    const failed = (await results).filter((r) => r.status === 'rejected')
    expect(failed.map((r) => r.reason as unknown)).toEqual(Array(3).fill(refused('rate_limited', /Try again/)))
    await save(small, { source: 'form', pdf: true })
  })

  it('names files after what they are', () => {
    const name = (n: string, ext = 'png') => cleanFileName(n, `x.${ext}`)
    expect(name('Logo v1.2.PNG')).toBe('Logo v1.2.png')
    expect(name('page.html')).toBe('page.png')
    expect(name('C:\\fakepath\\..\\my logo')).toBe('my logo.png')
    expect(name('../../etc/passwd', 'pdf')).toBe('passwd.pdf')
    expect(name('a\u202egnp.exe\r\nX: "y"')).toBe('agnp.exeX y.png')
    expect(name('')).toBe('file.png')
    expect(name('é'.repeat(400))).toHaveLength(124)
  })
})

describe('files in answers', () => {
  it('takes name, size, type and address from the upload, not from the visitor', async () => {
    const form = await openForm()
    const sent = await upload(form, await picture('red').webp().toBuffer(), 'Our logo.exe')
    expect(sent).toMatchObject({ name: 'Our logo.webp', type: 'image/webp' })
    await submit(form, { logo: [{ name: '<b>evil</b>.html', size: 1, type: 'text/html', url: sent.url }] })
    const [response] = await call(t, t.member, 'forms.submissions', form.id)
    const name = nameIn(sent.url)
    expect((await call(t, t.member, 'forms.submission', response!.id)).answers).toEqual({ logo: [{ ...sent, url: `/media/${name}` }] })
    expect(response!.label).toBe('Untitled response')
    expect(sent.size).toBe(readFileSync(pathOf(name)).length)
  })

  it('refuses made-up, replayed, repeated and other forms’ uploads', async () => {
    const [form, other] = [await openForm(), await openForm()]
    const png = await picture('red').png().toBuffer()
    const mine = await upload(form, png)
    const foreign = await upload(other, png)
    const member = (await save(await picture('blue').png().toBuffer())).url
    const bad = [foreign.url, member, nameIn(mine.url), mine.url.split('#')[0]!, `${mine.url}x`, `${member}#${mine.url.split('#')[1]!}`, 'https://evil.example/x.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA']
    for (const url of bad) await expect(submit(form, { logo: [{ ...mine, url }] }), url).rejects.toMatchObject({ code: 'invalid', fields: { logo: expect.stringContaining('add it again') as string } })
    await expect(submit(form, { logo: [mine, mine] })).rejects.toMatchObject({ code: 'invalid' })
    await expect(submit(form, { logo: [mine], more: [mine] })).rejects.toMatchObject({ fields: { more: expect.any(String) as string } })
    await expect(submit(form, { logo: Array(6).fill(mine) as FileAnswer[] })).rejects.toMatchObject({ fields: { logo: 'You can add up to 5 files.' } })
    // None of that used up the upload.
    await submit(form, { logo: [mine] }, 'key')
    await expect(submit(form, { logo: [mine] })).rejects.toMatchObject({ code: 'invalid' })
    // The same response again, because its sender never got an answer.
    await submit(form, { logo: [mine] }, 'key')
    expect(await call(t, t.member, 'forms.submissions', form.id)).toHaveLength(1)
    expect(await call(t, t.member, 'forms.submissions', other.id)).toHaveLength(0)
  })

  it('gives an upload to one of several responses sent at the same time', async () => {
    const form = await openForm()
    const file = await upload(form, await picture('red').png().toBuffer())
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => submit(form, { logo: [file] })))
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(await call(t, t.member, 'forms.submissions', form.id)).toHaveLength(1)
  })

  it('lets two visitors send the same image, and erases it with the last response', async () => {
    const form = await openForm()
    const png = await picture('red').png().toBuffer()
    const [a, b] = [await upload(form, png), await upload(form, png)]
    expect(a.url).not.toBe(b.url)
    expect(nameIn(a.url)).toBe(nameIn(b.url))
    await submit(form, { logo: [a] })
    await submit(form, { logo: [b] })
    const [second, first] = await call(t, t.member, 'forms.submissions', form.id)
    await call(t, t.owner, 'forms.purgeSubmission', first!.id)
    expect(stored()).toHaveLength(1)
    await call(t, t.owner, 'forms.purgeSubmission', second!.id)
    expect(stored()).toEqual([])
    expect(t.media.find(nameIn(a.url))).toBeNull()
  })

  it('erases a form’s files, except one that is on a page or that a member uploaded too', async () => {
    const form = await openForm()
    const pictures = await Promise.all(['red', 'blue', 'lime'].map((c) => picture(c).png().toBuffer()))
    const [gone, onPage, shared] = [await upload(form, pictures[0]!), await upload(form, pictures[1]!), await upload(form, pictures[2]!)]
    await submit(form, { logo: [gone, onPage] })
    await save(pictures[2]!)
    project({ content: `{"slots":{"hero":{"src":"/media/${nameIn(onPage.url)}"}}}` })
    await call(t, t.member, 'forms.remove', form.id)
    expect(stored()).toHaveLength(3)
    t.forms.purge(t.owner, form.id)
    expect(stored().sort()).toEqual([nameIn(onPage.url), nameIn(shared.url)].sort())
    expect(t.db.all('SELECT * FROM form_uploads')).toEqual([])
  })
})

function project(columns: Record<string, string>) {
  const by = t.member.userId
  t.db.insert('projects', { id: 'prj_1', name: 'Page', status: 'ready', step: 'review', brief: '{}', rev: 1, draft_rev: 0, checks: '[]', created_by: by, created_at: nowIso(), updated_by: by, updated_at: nowIso(), ...columns })
}

describe('housekeeping', () => {
  it('deletes uploads that were never sent after a day, and nothing else', async () => {
    const form = await openForm()
    const [sent, waiting, forgotten] = await Promise.all(['red', 'blue', 'lime'].map(async (c) => upload(form, await picture(c).png().toBuffer())))
    await submit(form, { logo: [sent!] })
    const age = (url: string) => t.db.run('UPDATE form_uploads SET created_at = ? WHERE id = ?', isoIn(-DAYS - 1000), url.split('#')[1]!)
    age(sent!.url)
    age(forgotten!.url)
    cleanUploads(t)
    expect(stored().sort()).toEqual([nameIn(sent!.url), nameIn(waiting!.url)].sort())
    await expect(submit(form, { logo: [forgotten!] })).rejects.toMatchObject({ code: 'invalid', fields: { logo: expect.stringContaining('add it again') as string } })
    await submit(form, { logo: [waiting!] })
  })

  it('deletes only old files that nothing refers to, wherever the reference is', async () => {
    const by = t.member.userId
    const now = nowIso()
    let shade = 0
    const add = async () => {
      const { name } = await save(await picture(`rgb(${(shade += 5)}, 0, 0)`).png().toBuffer())
      t.db.run('UPDATE media SET created_at = ? WHERE name = ?', isoIn(-8 * DAYS), name)
      return name
    }
    const json = (name: string) => JSON.stringify({ src: `/media/${name}` })
    const used: Record<string, string> = {}
    for (const place of ['upload', 'answers', 'content', 'brief', 'revision', 'publication', 'html', 'css', 'draft', 'files', 'sample', 'confirmation']) used[place] = await add()
    const form = await openForm()
    t.db.insert('form_uploads', { id: 'up_1', form_id: form.id, submission_id: null, media_name: used['upload']!, file_name: 'a.png', created_at: now })
    t.db.insert('submissions', { id: 'sub_1', form_id: form.id, form_version_id: form.live!.id, answers: json(used['answers']!), label: 'x', created_at: now })
    t.db.insert('templates', { id: 'tpl_1', name: 'T', description: '', category: '', draft_files: json(used['draft']!), draft_rev: 1, created_by: by, created_at: now, updated_at: now })
    t.db.insert('template_versions', { id: 'tv_1', template_id: 'tpl_1', number: 1, notes: '', files: json(used['files']!), manifest: '{}', sample: json(used['sample']!), skeleton_hash: '', created_by: by, created_at: now })
    // In the trash, so it can come back.
    project({ content: json(used['content']!), brief: json(used['brief']!), deleted_at: now, deleted_by: by })
    t.db.insert('project_revisions', { project_id: 'prj_1', rev: 1, content: json(used['revision']!), template_version_id: 'tv_1', summary: '', kind: 'edit', user_id: by, created_at: now })
    t.db.insert('publications', { id: 'pub_1', project_id: 'prj_1', rev: 1, title: '', html: `<img src="{{base}}media/${used['html']!}">`, css: `a{background:url(media/${used['css']!})}`, js: '', media: JSON.stringify([used['publication']]), created_by: by, created_at: now })
    t.db.insert('threads', { id: 'th_1', kind: 'chat', owner_id: by, title: '', created_at: now, updated_at: now })
    t.db.insert('runs', { id: 'run_1', thread_id: 'th_1', kind: 'chat', status: 'waiting', model_id: 'm', started_by: by, started_at: now })
    t.db.insert('confirmations', { id: 'con_1', run_id: 'run_1', tool: 'x', args: json(used['confirmation']!), status: 'pending', created_at: now, expires_at: now })
    const unused = await add()
    const recent = (await save(await picture('white').png().toBuffer())).name
    // Uploaded again today, so someone is about to use it.
    const again = await add()
    await save(readFileSync(pathOf(again)))
    const kept = t.db.one<{ created_at: string }>('SELECT created_at FROM media WHERE name = ?', again)!.created_at > isoIn(-60_000)
    expect(kept).toBe(true)

    expect(cleanMedia(t)).toEqual([unused])
    expect(stored().sort()).toEqual([...Object.values(used), recent, again].sort())
    expect(cleanMedia(t)).toEqual([])
  })

  it('cleans up after a crash but leaves fresh and unknown files alone', async () => {
    const { name } = await save(await picture('red').png().toBuffer())
    const lost = `${'a'.repeat(64)}.png`
    const files = [`.${'0'.repeat(16)}.tmp`, `.${'1'.repeat(16)}.tmp`, lost, `${'b'.repeat(64)}.png`, 'notes.txt']
    for (const f of files) writeFileSync(pathOf(f), 'x')
    const old = new Date(Date.now() - 8 * DAYS)
    for (const f of [files[0]!, lost, 'notes.txt', name]) utimesSync(pathOf(f), old, old)
    expect(cleanMedia(t)).toEqual([lost])
    expect(stored().sort()).toEqual([files[1]!, files[3]!, 'notes.txt', name].sort())
  })
})

describe('the workspace logo', () => {
  const status = async (url: string, as: Actor | null = null) => (await request(t, APP + url, { as })).status
  const uploaded = async (color: string) => ((await (await post('/api/upload/media', await picture(color).png().toBuffer(), { as: t.owner })).json()) as { url: string }).url

  it('is the only file visitors can load, and only while it is the logo', async () => {
    const [red, blue, other] = [await uploaded('red'), await uploaded('blue'), await uploaded('green')]
    expect(await status(red)).toBe(401)
    expect(await call(t, t.owner, 'workspace.update', { logo: red })).toMatchObject({ logo: red })
    expect(await call(t, t.member, 'workspace.get')).toMatchObject({ logo: red })
    expect([await status(red), await status(blue), await status(other), await status(`/media/${'0'.repeat(64)}.png`)]).toEqual([200, 401, 401, 401])
    // Another name leaves it as it is.
    expect(await call(t, t.owner, 'workspace.update', { name: 'Acme' })).toMatchObject({ logo: red })
    await call(t, t.owner, 'workspace.update', { logo: blue })
    expect([await status(red), await status(blue)]).toEqual([401, 200])
    await call(t, t.owner, 'workspace.update', { logo: null })
    expect([await status(red), await status(blue), await status(blue, t.member)]).toEqual([401, 401, 200])
  })

  it('is shown on public forms and invites', async () => {
    const logo = await uploaded('red')
    await call(t, t.owner, 'workspace.update', { logo })
    expect(await call(t, null, 'publicForms.get', (await openForm()).publicId)).toMatchObject({ workspaceLogo: logo })
    const { url } = await call(t, t.owner, 'members.invite', 'new@pageflow.test')
    expect(await call(t, null, 'auth.getInvite', url.split('/').at(-1)!)).toMatchObject({ workspaceLogo: logo })
  })

  it('is changed only by the owner', async () => {
    const logo = await uploaded('red')
    await call(t, t.owner, 'workspace.update', { logo })
    for (const next of [null, await uploaded('blue')]) {
      await expect(call(t, t.member, 'workspace.update', { logo: next })).rejects.toEqual(refused('forbidden'))
      await expect(call(t, null, 'workspace.update', { logo: next })).rejects.toEqual(refused('unauthenticated'))
    }
    expect(await call(t, t.member, 'workspace.get')).toMatchObject({ logo })
  })

  it('has to be an image that is stored in this workspace', async () => {
    const elsewhere = setup()
    const foreign = await elsewhere.media.save({ data: await picture('pink').png().toBuffer(), source: 'member', userId: null, pdf: false })
    await elsewhere.cleanup()
    const pdf = await save(PDF, { pdf: true })
    const { name } = await save(await picture('red').png().toBuffer())
    for (const logo of [foreign.url, pdf.url, name, `https://evil.test/media/${name}`, `/media//media/${name}`, `/media/../media/${name}`, 'data:image/png;base64,AA==', ''])
      await expect(call(t, t.owner, 'workspace.update', { logo }), logo).rejects.toMatchObject({ code: 'invalid', fields: { logo: expect.any(String) as string } })
    expect(await call(t, t.owner, 'workspace.get')).toMatchObject({ logo: null })
  })

  it('is kept while it is used, and cleaned up after it was replaced', async () => {
    const [before, now] = [await uploaded('red'), await uploaded('blue')]
    await call(t, t.owner, 'workspace.update', { logo: before })
    t.db.run('UPDATE media SET created_at = ?', isoIn(-8 * DAYS))
    expect(cleanMedia(t)).toEqual([now.slice('/media/'.length)])
    expect(await status(before)).toBe(200)
    await call(t, t.owner, 'workspace.update', { logo: null })
    expect(cleanMedia(t)).toEqual([before.slice('/media/'.length)])
  })
})
