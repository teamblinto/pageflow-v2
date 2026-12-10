import type { Answers, FormField, FormSchema } from '@pageflow/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP, call, request, setup, type TestContext } from '../../test/helpers'
import type { BusEvent } from '../bus'
import { saveWorkspaceSettings } from '../members/settings'
import { DAY, newId, nowIso } from '../util'
import { checkAnswers } from './answers'
import { cleanFileName } from './uploads'

const field = (id: string, patch: Partial<FormField> = {}): FormField => ({ id, type: 'short_text', label: `Question ${id}`, help: '', required: false, ...patch })
const schemaOf = (...fields: FormField[]): FormSchema => ({ title: 'Brief', description: '', submitLabel: 'Send', thanksMessage: 'Thanks.', fields })
const refused = (code: string, message?: string) => expect.objectContaining({ code, ...(message ? { message } : {}) }) as Error

let t: TestContext
beforeEach(() => {
  t = setup({ env: { NODE_ENV: 'test', PAGEFLOW_RATE_LIMIT_SCALE: '1000' } })
  saveWorkspaceSettings(t.db, { name: 'Acme Studio' })
})
afterEach(async () => {
  vi.useRealTimers()
  await t.cleanup()
})

async function draftForm(...fields: FormField[]) {
  const form = await call(t, t.member, 'forms.create')
  return call(t, t.member, 'forms.saveDraft', { formId: form.id, rev: form.rev, draft: schemaOf(...fields) })
}
async function openForm(...fields: FormField[]) {
  return call(t, t.member, 'forms.publish', (await draftForm(...fields)).id)
}
type Open = Awaited<ReturnType<typeof openForm>>
const submit = (form: Open, answers: Answers, o: { versionId?: string; trap?: string; key?: string } = {}) =>
  call(t, null, 'publicForms.submit', { publicId: form.publicId, versionId: o.versionId ?? form.live!.id, key: o.key ?? newId('key'), answers, trap: o.trap ?? '' })
const responses = (form: Open) => call(t, t.member, 'forms.submissions', form.id)
const read = (response: { id: string } | undefined) => call(t, t.member, 'forms.submission', response!.id)

function project(submissionId: string, name = 'Page') {
  const id = `prj_${name}`
  const now = nowIso()
  const by = t.member.userId
  t.db.insert('projects', { id, name, status: 'draft', step: 'brief', brief: '{"answers":["kept"]}', submission_id: submissionId, rev: 0, draft_rev: 0, checks: '[]', created_by: by, created_at: now, updated_by: by, updated_at: now })
  return id
}
function listen() {
  const events: string[] = []
  t.bus.on((e: BusEvent) => e.kind === 'change' && events.push(`${e.topic}:${e.id ?? ''}`))
  return events
}
const audited = () => t.db.all<{ action: string; actor_id: string | null }>("SELECT action, actor_id FROM audit_log WHERE action LIKE '%purged' OR action LIKE '%deleted'")

describe('editing', () => {
  it('starts with one question and a link that can’t be guessed', async () => {
    const form = await call(t, t.member, 'forms.create', { title: ' Client brief ' })
    expect(form).toMatchObject({ title: 'Client brief', status: 'draft', questionCount: 1, responseCount: 0, live: null, hasUnpublishedChanges: false, rev: 1 })
    expect(form.publicId).toMatch(/^[\w-]{16}$/)
    expect(form.id).not.toContain(form.publicId)
    expect((await call(t, t.member, 'forms.create')).title).toBe('Untitled form')
  })

  it('refuses a save on an old draft and keeps the newer one', async () => {
    const form = await call(t, t.member, 'forms.create')
    const saved = await call(t, t.member, 'forms.saveDraft', { formId: form.id, rev: 1, draft: schemaOf(field('a')) })
    expect(saved.rev).toBe(2)
    await expect(call(t, t.owner, 'forms.saveDraft', { formId: form.id, rev: 1, draft: schemaOf(field('b')) })).rejects.toEqual(refused('conflict'))
    expect((await call(t, t.member, 'forms.get', form.id)).draft.fields[0]!.id).toBe('a')
  })

  it('accepts unfinished drafts but not broken ones', async () => {
    const { id, rev } = await draftForm(field('a', { label: '' }), field('b', { type: 'choice', options: ['', ''] }))
    for (const fields of [[field('a'), field('a')], [field('constructor')], [field('a', { options: ['One', 'Two'] })]])
      await expect(call(t, t.member, 'forms.saveDraft', { formId: id, rev, draft: schemaOf(...fields) })).rejects.toEqual(refused('invalid'))
  })

  it.each<[string, FormField[]]>([
    ['Add at least one question first.', [field('s', { type: 'section' })]],
    ['Every question needs a title.', [field('a', { label: '  ' })]],
    ['Choice questions need at least two options.', [field('a', { type: 'choice', options: ['One', ' '] })]],
    ['Choice questions need at least two options.', [field('a', { type: 'dropdown' })]],
    ['A choice question has the same option twice.', [field('a', { type: 'checkboxes', options: ['One', 'one '] })]],
  ])('doesn’t publish: %s', async (message, fields) => {
    const form = await draftForm(...fields)
    await expect(call(t, t.member, 'forms.publish', form.id)).rejects.toEqual(refused('invalid', message))
    await expect(call(t, null, 'publicForms.get', form.publicId)).rejects.toEqual(refused('not_found'))
  })

  it('freezes each version and shows visitors only what is live', async () => {
    const first = await openForm(field('a', { type: 'choice', options: [' One ', '', 'Two'] }))
    expect(first).toMatchObject({ status: 'open', hasUnpublishedChanges: false, live: { number: 1 } })
    expect(first.live!.schema.fields[0]!.options).toEqual(['One', 'Two'])
    const edited = await call(t, t.member, 'forms.saveDraft', { formId: first.id, rev: first.rev, draft: schemaOf(field('b')) })
    expect(edited.hasUnpublishedChanges).toBe(true)
    expect(await call(t, null, 'publicForms.get', first.publicId)).toEqual({ publicId: first.publicId, versionId: first.live!.id, schema: first.live!.schema, workspaceName: 'Acme Studio', workspaceLogo: null })
    const second = await call(t, t.member, 'forms.publish', first.id)
    expect(second.live).toMatchObject({ number: 2 })
    expect(t.db.one('SELECT schema FROM form_versions WHERE id = ?', first.live!.id)).toEqual({ schema: JSON.stringify(first.live!.schema) })
    // Nothing changed, so visitors who are answering aren't interrupted.
    expect((await call(t, t.member, 'forms.publish', first.id)).live!.id).toBe(second.live!.id)
  })

  it('lists forms with their counts, newest first, and copies only the questions', async () => {
    const form = await openForm(field('a'), field('s', { type: 'section' }))
    await submit(form, { a: 'One' })
    const copy = await call(t, t.owner, 'forms.duplicate', form.id)
    expect(copy).toMatchObject({ title: 'Brief (copy)', status: 'draft', live: null, responseCount: 0, createdBy: t.owner.userId, rev: 1 })
    expect(copy.publicId).not.toBe(form.publicId)
    t.db.run("UPDATE forms SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", form.id)
    const list = await call(t, t.member, 'forms.list')
    expect(list.map((f) => [f.id, f.questionCount, f.responseCount])).toEqual([[copy.id, 1, 0], [form.id, 1, 1]])
    expect(list[1]!.lastResponseAt).toBe((await responses(form))[0]!.createdAt)
  })
})

describe('answering', () => {
  const options = ['Red', 'Green', 'Blue']
  it('cleans what is sent and drops everything the form didn’t ask for', async () => {
    const form = await openForm(
      field('sec', { type: 'section' }), field('empty'), field('name'), field('long', { type: 'long_text' }), field('mail', { type: 'email' }), field('link', { type: 'url' }), field('phone', { type: 'phone' }),
      field('count', { type: 'number' }), field('day', { type: 'date' }), field('one', { type: 'choice', options }), field('many', { type: 'checkboxes', options }), field('list', { type: 'dropdown', options }),
    )
    await submit(form, {
      sec: 'x', other: 'x', empty: '  ', name: ' Bright\u0000well\nDental ', long: 'a\r\nb', mail: 'a@b.co', link: 'example.com/x', phone: '+44 20 7946 0000',
      count: '1,250.50', day: '2028-02-29', one: 'Red', many: ['Blue', 'Red', 'Blue'], list: 'Green',
    })
    const [response] = await responses(form)
    expect(response).toMatchObject({ label: 'Brightwell Dental', formVersionId: form.live!.id, usedByProjectIds: [] })
    expect((await read(response)).answers).toEqual({
      name: 'Brightwell Dental', long: 'a\nb', mail: 'a@b.co', link: 'https://example.com/x', phone: '+44 20 7946 0000',
      count: '1,250.50', day: '2028-02-29', one: 'Red', many: ['Red', 'Blue'], list: 'Green',
    })
  })

  it.each<[FormField['type'], Answers[string][]]>([
    ['short_text', ['x'.repeat(1001), ['a'], [{ name: 'a', size: 1, type: 'image/png', url: '/media/x' }]]],
    ['email', ['a@b', 'a b@c.de', `${'a'.repeat(260)}@b.co`]],
    ['url', ['example', 'javascript:alert(1)', 'data:text/html,x.y', 'ftp://example.com', 'https://exa mple.com']],
    ['phone', ['12', 'call me']],
    ['number', ['ten', '1e5', '-']],
    ['date', ['2027-02-29', '01/02/2027', 'tomorrow', '2027-13-01']],
    ['choice', ['Purple', ['Red'], 'red']],
    ['dropdown', ['Purple']],
    ['checkboxes', ['Red', ['Red', 'Purple']]],
    ['file', ['logo.png', ['logo.png']]],
  ])('refuses a wrong %s by question', async (type, values) => {
    const form = await openForm(field('a', { type, ...(['choice', 'dropdown', 'checkboxes'].includes(type) && { options }) }))
    for (const value of values) {
      const error = await submit(form, { a: value }).catch((e: unknown) => e)
      expect(error, JSON.stringify(value)).toMatchObject({ code: 'invalid', fields: { a: expect.any(String) as string } })
    }
    expect(await responses(form)).toEqual([])
  })

  it('insists on required answers of every type', async () => {
    const types = ['short_text', 'date', 'choice', 'checkboxes', 'file'] as const
    const form = await openForm(...types.map((type) => field(type, { type, required: true, ...(type.startsWith('ch') && { options }) })), field('s', { type: 'section', required: true }))
    const error = await submit(form, { short_text: ' ', checkboxes: [], file: [], choice: null }).catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: 'invalid',
      fields: { short_text: 'Please answer this question.', date: 'Please answer this question.', choice: 'Choose one.', checkboxes: 'Choose at least one.', file: 'Add a file.' },
    })
  })

  it('tells visitors when the questions changed, the form closed or the link is wrong', async () => {
    const form = await openForm(field('a'))
    const other = await openForm(field('a'))
    await expect(submit(form, { a: 'x' }, { versionId: other.live!.id })).rejects.toEqual(refused('conflict'))
    const edited = await call(t, t.member, 'forms.saveDraft', { formId: form.id, rev: form.rev, draft: schemaOf(field('b')) })
    const next = await call(t, t.member, 'forms.publish', edited.id)
    await expect(submit(form, { a: 'x' })).rejects.toEqual(refused('conflict'))
    await call(t, t.member, 'forms.setOpen', form.id, false)
    await expect(submit(next, { b: 'x' })).rejects.toEqual(refused('expired'))
    await expect(call(t, null, 'publicForms.get', form.publicId)).rejects.toEqual(refused('expired'))
    await expect(call(t, null, 'publicForms.get', form.id)).rejects.toEqual(refused('not_found'))
    await call(t, t.member, 'forms.setOpen', form.id, true)
    await submit(next, { b: 'x' })
    expect(await responses(form)).toHaveLength(1)
  })

  it('thanks bots and keeps nothing', async () => {
    const form = await openForm(field('a', { required: true }))
    expect(await submit(form, {}, { trap: 'http://spam' })).toBeNull()
    expect(await responses(form)).toEqual([])
  })

  it('keeps old responses with the questions they answered', async () => {
    const form = await openForm(field('a', { label: 'Old question' }))
    await submit(form, { a: 'First' })
    const draft = schemaOf(field('b', { label: 'New question' }))
    await call(t, t.member, 'forms.saveDraft', { formId: form.id, rev: form.rev, draft })
    const next = await call(t, t.member, 'forms.publish', form.id)
    const events = listen()
    await submit(next, { b: 'x'.repeat(300) })
    expect(events).toEqual([expect.stringMatching(/^submissions:sub_/), `forms:${form.id}`])
    const list = await responses(form)
    expect((await Promise.all(list.map(read))).map((r) => r.schema.fields[0]!.label)).toEqual(['New question', 'Old question'])
    expect(list[0]!.label).toHaveLength(120)
    expect((await read(list[1])).answers).toEqual({ a: 'First' })
    expect(Object.keys(list[0]!).sort()).toEqual(['createdAt', 'formId', 'formVersionId', 'id', 'label', 'usedByProjectIds'])
  })

  it('joins lines, and keeps other spaces as they were typed', async () => {
    const form = await openForm(field('a'))
    await submit(form, { a: ' One  two \n\t three\r\n\r\nfour ' })
    expect((await read((await responses(form))[0])).answers).toEqual({ a: 'One  two three four' })
  })

  it('takes a retry once, also when the form or its files are no longer there for it', async () => {
    const form = await openForm(field('a'))
    const other = await openForm(field('a'))
    const key = 'made-up-by-the-page'
    await submit(form, { a: 'One' }, { key })
    const events = listen()
    await submit(form, { a: 'One' }, { key })
    await call(t, t.member, 'forms.saveDraft', { formId: form.id, rev: form.rev, draft: schemaOf(field('b', { required: true })) })
    await call(t, t.member, 'forms.publish', form.id)
    await submit(form, { a: 'One' }, { key })
    await call(t, t.member, 'forms.setOpen', form.id, false)
    await submit(form, { a: 'One' }, { key })
    expect(events.filter((e) => e.startsWith('submissions'))).toEqual([])
    expect(await responses(form)).toHaveLength(1)
    await expect(submit(form, { a: 'One' })).rejects.toEqual(refused('expired'))
    // Another form doesn't know the key, and a refused answer doesn't use it up.
    await expect(submit(other, { a: 'x'.repeat(1001) }, { key })).rejects.toEqual(refused('invalid'))
    await submit(other, { a: 'Two' }, { key })
    expect(await responses(other)).toHaveLength(1)
  })
})

describe('limits on strangers', () => {
  const insert = (form: Open, count: number, bytes = 2) =>
    t.db.run(
      `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) INSERT INTO submissions (id, form_id, form_version_id, answers, label, created_at) SELECT ? || i, ?, ?, hex(zeroblob(?)), 'x', '2026' FROM n`,
      count, newId('sub'), form.id, form.live!.id, bytes / 2,
    )

  it('reads the worst text quickly, whatever the question', async () => {
    const types = ['short_text', 'long_text', 'email', 'url', 'phone', 'number', 'date', 'choice', 'dropdown'] as const
    const run = (length: number) => [`a${' '.repeat(length - 2)}a`, `a${'\n '.repeat(length / 2 - 1)}a`, `a@${'.'.repeat(length - 4)} a`, `https://${'.'.repeat(length - 10)} a`, `${'1'.repeat(length - 1)}x`, `${'1 ,'.repeat(Math.floor(length / 3) - 1)}x`]
    for (const type of types) {
      // Every question of the largest form, with as much as one request can carry.
      const form = await openForm(...Array.from({ length: 100 }, (_, i) => field(`q${i}`, { type, ...(['choice', 'dropdown'].includes(type) && { options: ['One', 'Two'] }) })))
      for (const [length, questions] of [[20_000, 45], [2000, 100], [1000, 100], [250, 100]] as const)
        for (const text of run(length)) {
          const start = performance.now()
          await submit(form, Object.fromEntries(Array.from({ length: questions }, (_, i) => [`q${i}`, text]))).catch(() => null)
          expect(performance.now() - start, `${type}, ${length}: ${text.slice(0, 12)}`).toBeLessThan(400)
        }
    }
    // Short enough to reach the patterns, and often enough to show one that is too slow.
    const links = schemaOf(...Array.from({ length: 1000 }, (_, i) => field(`q${i}`, { type: 'url' })))
    const slow = `https://${'.'.repeat(1990)} a`
    const before = performance.now()
    checkAnswers(links, Object.fromEntries(links.fields.map((f) => [f.id, slow])), () => null)
    expect(performance.now() - before).toBeLessThan(1000)
    const start = performance.now()
    for (const part of [' ', '.', '/', '.a', ' .', '\u202e']) cleanFileName(part.repeat(2_000_000 / part.length), 'x.png')
    expect(performance.now() - start).toBeLessThan(1000)
  }, 30_000)

  it('refuses answers that are too long together', async () => {
    const form = await openForm(...Array.from({ length: 11 }, (_, i) => field(`q${i}`, { type: 'long_text' })))
    const answers = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`q${i}`, 'x'.repeat(19_900)]))
    await expect(submit(form, answers(11))).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('200,000') as string })
    await submit(form, answers(10))
  })

  it.each([['responses', 10_000, 2, 1], ['bytes', 2, 100, 1024 * 1024]])('closes a form that is full of %s, until some are deleted', async (_what, count, bytes, scale) => {
    // Writing 200 MB takes seconds, so here every byte counts for more.
    const one = t.db.one.bind(t.db)
    vi.spyOn(t.db, 'one').mockImplementation((sql, ...values) => {
      const row = one<{ bytes: number }>(sql, ...values)
      return sql.includes('octet_length') ? { ...row, bytes: row!.bytes * scale } : row
    })
    const form = await openForm(field('a'))
    const key = 'sent-before'
    await submit(form, { a: 'One' }, { key })
    insert(form, count, bytes)
    for (const refusedCall of [submit(form, { a: 'x' }), call(t, null, 'publicForms.get', form.publicId)]) await expect(refusedCall).rejects.toMatchObject({ code: 'expired', message: expect.stringContaining('full') as string })
    await submit(form, { a: 'One' }, { key })
    t.db.run("DELETE FROM submissions WHERE created_at = '2026'")
    await submit(form, { a: 'Two' })
  })

  it('never reads answers for the list', async () => {
    const form = await openForm(field('a'))
    await submit(form, { a: 'One' })
    t.db.run("UPDATE submissions SET answers = 'not JSON'")
    const all = vi.spyOn(t.db, 'all')
    expect(await responses(form)).toMatchObject([{ label: 'One' }])
    expect(all.mock.calls.map(([sql]) => sql).filter((sql) => /FROM submissions/.test(sql)).some((sql) => /\*|answers/.test(sql))).toBe(false)
  })

  it('stops before the disk is full', async () => {
    const form = await openForm(field('a'))
    vi.spyOn(t.disk, 'free').mockReturnValue(-1)
    await expect(submit(form, { a: 'x' })).rejects.toMatchObject({ code: 'network', message: expect.stringContaining('disk space') as string })
    expect(await responses(form)).toEqual([])
  })

  it('takes only so many responses a day from one network', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const strict = setup()
    const created = await call(strict, strict.member, 'forms.create')
    const many = Array.from({ length: 10 }, (_, i) => field(`q${i}`, { type: 'long_text' }))
    await call(strict, strict.member, 'forms.saveDraft', { formId: created.id, rev: created.rev, draft: schemaOf(...many) })
    const form = await call(strict, strict.member, 'forms.publish', created.id)
    const send = async (ip: string, answers: Answers = { q0: 'x' }, key = newId('key')) => {
      vi.advanceTimersByTime(10_000)
      const body = JSON.stringify([{ publicId: form.publicId, versionId: form.live!.id, key, answers, trap: '' }])
      return (await request(strict, `${APP}/api/rpc/publicForms.submit`, { method: 'POST', body, ip })).status
    }
    const attacker = (i: number) => `2001:db8:1:2::${i.toString(16)}`
    expect(await send(attacker(0), undefined, 'first')).toBe(200)
    for (let i = 1; i < 100; i++) expect(await send(attacker(i))).toBe(200)
    expect(await send(attacker(101))).toBe(429)
    expect(await send(attacker(102), undefined, 'first')).toBe(200)
    // Few but long ones are limited too.
    const long = Object.fromEntries(many.map((f) => [f.id, 'x'.repeat(19_900)]))
    let taken = 0
    while ((await send('10.0.0.8', long)) === 200) taken++
    expect(taken).toBe(26)
    expect(await send('10.0.0.9')).toBe(200)
    vi.advanceTimersByTime(DAY)
    expect(await send(attacker(103))).toBe(200)
    await strict.cleanup()
  })
})

describe('deleting', () => {
  it('closes the link at once and restores the form as it was', async () => {
    const form = await openForm(field('a'))
    await submit(form, { a: 'Wren Studio' })
    const [response] = await responses(form)
    await call(t, t.member, 'forms.remove', form.id)
    await expect(call(t, null, 'publicForms.get', form.publicId)).rejects.toEqual(refused('not_found'))
    await expect(submit(form, { a: 'x' })).rejects.toEqual(refused('not_found'))
    for (const gone of [call(t, t.member, 'forms.get', form.id), responses(form), call(t, t.member, 'forms.submission', response!.id)]) await expect(gone).rejects.toEqual(refused('not_found'))
    expect(await call(t, t.member, 'forms.list')).toEqual([])
    expect(t.forms.search('wren', 10)).toEqual([])
    const [item] = t.forms.trashed()
    expect(item).toMatchObject({ kind: 'form', id: form.id, label: 'Brief', deletedBy: t.member.userId })
    expect(Date.parse(item!.purgesAt) - Date.parse(item!.deletedAt)).toBe(30 * 86_400_000)
    // A project made from the response can still show it.
    const used = project(response!.id)
    expect((await call(t, t.member, 'forms.submission', response!.id)).usedByProjectIds).toEqual([used])
    t.forms.restore(t.member, form.id)
    expect(await call(t, t.member, 'forms.get', form.id)).toMatchObject({ status: 'open', responseCount: 1 })
    expect(t.forms.trashed()).toEqual([])
    expect(() => t.forms.restore(t.member, form.id)).toThrow(refused('not_found'))
  })

  it('erases a response for the owner only, and projects keep their copy', async () => {
    const form = await openForm(field('a'))
    await submit(form, { a: 'One' })
    await submit(form, { a: 'Two' })
    const [two] = await responses(form)
    const id = project(two!.id)
    await expect(call(t, t.member, 'forms.purgeSubmission', two!.id)).rejects.toEqual(refused('forbidden'))
    expect(() => t.forms.purgeSubmission(t.member, two!.id)).toThrow(refused('forbidden'))
    const events = listen()
    await call(t, t.owner, 'forms.purgeSubmission', two!.id)
    expect(events.sort()).toEqual([`forms:${form.id}`, `projects:${id}`, `submissions:${two!.id}`])
    expect((await responses(form)).map((r) => r.label)).toEqual(['One'])
    expect(t.db.one('SELECT submission_id, brief FROM projects WHERE id = ?', id)).toEqual({ submission_id: null, brief: '{"answers":["kept"]}' })
    expect(audited()).toEqual([{ action: 'submission.purged', actor_id: t.owner.userId }])
    await expect(call(t, t.owner, 'forms.purgeSubmission', two!.id)).rejects.toEqual(refused('not_found'))
  })

  it('erases a form with all versions and responses, but only from the trash', async () => {
    const form = await openForm(field('a'))
    await submit(form, { a: 'One' })
    const id = project((await responses(form))[0]!.id)
    expect(() => t.forms.purge(t.owner, form.id)).toThrow(refused('not_found'))
    await call(t, t.member, 'forms.remove', form.id)
    expect(() => t.forms.purge(t.member, form.id)).toThrow(refused('forbidden'))
    t.forms.purge(null, form.id)
    for (const table of ['forms', 'form_versions', 'submissions']) expect(t.db.all(`SELECT * FROM ${table}`), table).toEqual([])
    expect(t.db.one('SELECT submission_id FROM projects WHERE id = ?', id)).toEqual({ submission_id: null })
    expect(audited()).toEqual([{ action: 'form.deleted', actor_id: t.member.userId }, { action: 'form.purged', actor_id: null }])
  })
})

describe('search', () => {
  it('finds forms and responses, best matches first, also with other letters', async () => {
    const form = await openForm(field('a'))
    for (const a of ['Großes Café Ölmühle', 'My Wren', 'Wren Studio']) await submit(form, { a })
    await call(t, t.member, 'forms.create', { title: 'For wrens' })
    expect(t.forms.search('WREN', 10).map((r) => [r.kind, r.label, r.hint])).toEqual([
      ['submission', 'Wren Studio', 'Brief'],
      ['form', 'For wrens', '0 responses'],
      ['submission', 'My Wren', 'Brief'],
    ])
    expect(t.forms.search('wren', 1)).toHaveLength(1)
    expect(t.forms.search('ölmü', 10)).toHaveLength(1)
    expect(t.forms.search('%', 10)).toEqual([])
    expect(t.forms.search('brief', 10)[0]).toMatchObject({ kind: 'form', id: form.id, hint: '3 responses' })
  })
})

it('limits how often a visitor can send a form', async () => {
  const strict = setup()
  const send = () => request(strict, `${APP}/api/rpc/publicForms.submit`, { method: 'POST', body: JSON.stringify([{ publicId: 'x', versionId: 'x', key: 'x', answers: {}, trap: 'bot' }]) })
  const codes = []
  for (let i = 0; i < 11; i++) codes.push((await send()).status)
  await strict.cleanup()
  expect(codes).toEqual([...Array<number>(10).fill(200), 429])
})
