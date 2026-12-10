import type { Id, TrashItem } from '@pageflow/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLibrary } from '.'
import { call } from '../../test/helpers'
import type { Lifecycle } from '../ops/lifecycle'
import type { Library, Services } from '../services'
import { DAY, isoIn } from '../util'
import { addTemplate, audited, builtWith, draftWith, kit, problem, type Kit } from './testkit'

const fakeForms = () => ({ trashed: vi.fn<Library['trashed']>(() => []), purge: vi.fn<Library['purge']>(), search: vi.fn<Library['search']>(() => []) })
let forms: ReturnType<typeof fakeForms>
let t: Kit
beforeEach(() => {
  forms = fakeForms()
  t = kit({ forms: forms as unknown as Services['forms'] })
})
afterEach(() => t.cleanup())

describe('search', () => {
  const named = async (...names: string[]) => {
    for (const name of names) await t.projects.rename(t.member, (await t.projects.create(t.member, { prompt: 'x' })).id, name)
  }
  const labels = async (text: string) => (await call(t, t.member, 'search.query', text)).map((r) => r.label)

  it('merges projects, forms, templates and responses in that order', async () => {
    const { latest } = await addTemplate(t, 'Bright template')
    await draftWith(t, latest.id)
    await named('Other', 'A bright one')
    forms.search.mockReturnValue([
      { kind: 'submission', id: 's', label: 'Bright Ltd', hint: 'Client brief' },
      { kind: 'form', id: 'f', label: 'Bright form', hint: '2 responses' },
    ])
    expect((await call(t, t.member, 'search.query', ' bright ')).map((r) => [r.kind, r.label, r.hint])).toEqual([
      ['project', 'Brightwell', 'Bright template'],
      ['project', 'A bright one', 'Draft'],
      ['form', 'Bright form', '2 responses'],
      ['template', 'Bright template', 'Services'],
      ['submission', 'Bright Ltd', 'Client brief'],
    ])
    expect(forms.search.mock.lastCall?.[0]).toBe('bright')
  })

  it('puts better matches first and takes everything literally', async () => {
    await named('Solène 100%', 'a_b', 'axb', 'The outline', 'Our line', 'Line one', 'back\\slash')
    expect(await labels('line')).toEqual(['Line one', 'Our line', 'The outline'])
    expect(await labels('%')).toEqual(['Solène 100%'])
    expect(await labels('a_b')).toEqual(['a_b'])
    expect(await labels('\\')).toEqual(['back\\slash'])
    expect(await labels('SOLÈNE')).toEqual(['Solène 100%'])
    expect(await labels("' OR 1=1 --")).toEqual([])
  })

  it('shows the newest before anyone types, up to 24, and nothing from the trash', async () => {
    await named(...Array.from({ length: 26 }, (_, i) => `P${i}`))
    await t.projects.remove(t.member, (await t.projects.list(t.member))[0]!.id)
    const found = await labels('')
    expect([found.length, found[0]]).toEqual([24, 'P24'])
  })
})

describe('trash', () => {
  it('lists what was deleted, newest first, with 30 days to go', async () => {
    const template = await addTemplate(t)
    const project = await builtWith(t, template.latest.id)
    await t.projects.remove(t.member, project.id)
    await t.templates.remove(t.owner, template.id)
    t.db.run('UPDATE projects SET deleted_at = ?', '2026-01-01T00:00:00.000Z')
    const list = await call(t, t.member, 'trash.list')
    expect(list.map((i) => [i.kind, i.label, i.deletedBy])).toEqual([['template', 'Plain', t.owner.userId], ['project', 'Brightwell', t.member.userId]])
    expect(list[1]?.purgesAt).toBe('2026-01-31T00:00:00.000Z')
  })

  it('lets members restore and only the owner purge', async () => {
    const { id } = await addTemplate(t)
    await t.templates.remove(t.member, id)
    expect(await problem(() => call(t, t.member, 'trash.purge', 'template', id))).toMatchObject({ code: 'forbidden' })
    // AI tools call the service without going through HTTP.
    expect(await problem(() => t.trash.purge(t.member, 'template', id))).toMatchObject({ code: 'forbidden' })
    await call(t, t.member, 'trash.restore', 'template', id)
    for (const fn of [
      () => call(t, t.member, 'trash.restore', 'template', id),
      () => call(t, t.owner, 'trash.purge', 'template', id),
      () => call(t, t.owner, 'trash.purge', 'project', 'prj_none'),
      () => call(t, t.member, 'trash.restore', 'project', 'prj_none'),
    ])
      expect(await problem(fn)).toMatchObject({ code: 'not_found', message: 'This item is already gone.' })
    expect((await t.templates.get(t.member, id)).name).toBe('Plain')
    await t.templates.remove(t.member, id)
    await call(t, t.owner, 'trash.purge', 'template', id)
    expect(await call(t, t.owner, 'trash.list')).toEqual([])
    expect(audited(t).slice(-3)).toEqual([
      { action: 'template.restored', actor_id: t.member.userId },
      { action: 'template.deleted', actor_id: t.member.userId },
      { action: 'template.purged', actor_id: t.owner.userId },
    ])
  })

  it('empties itself after 30 days, and one failure doesn’t stop the rest', async () => {
    const template = await addTemplate(t)
    const another = await addTemplate(t, 'Another')
    const old = await builtWith(t, template.latest.id)
    const recent = await builtWith(t, template.latest.id)
    const kept = await builtWith(t, another.latest.id)
    for (const p of [old, recent]) await t.projects.remove(t.member, p.id)
    for (const x of [template, another]) await t.templates.remove(t.member, x.id)
    t.db.run('UPDATE projects SET deleted_at = ? WHERE id = ?', isoIn(-30 * DAY - 1000), old.id)
    t.db.run('UPDATE projects SET deleted_at = ? WHERE id = ?', isoIn(-30 * DAY + 60_000), recent.id)
    t.db.run('UPDATE templates SET deleted_at = ?', isoIn(-31 * DAY))
    const form = (id: Id): TrashItem => ({ kind: 'form', id, label: id, deletedAt: '2020-01-01', deletedBy: 'x', purgesAt: '2020-01-31' })
    forms.trashed.mockReturnValue([form('broken'), form('fine')])
    forms.purge.mockImplementationOnce(() => {
      throw new Error('disk')
    })
    const failed = vi.fn<(message: string, fields?: Record<string, unknown>) => void>()
    const jobs: { ms: number; fn: () => void }[] = []
    const lifecycle = { every: (_name: string, ms: number, fn: () => void) => void jobs.push({ ms, fn }) } as unknown as Lifecycle
    createLibrary({ ...t, log: { ...t.log, error: failed }, lifecycle })
    expect(jobs.map((j) => j.ms)).toEqual([DAY])
    jobs[0]!.fn()

    expect(t.projects.trashed().map((p) => p.id)).toEqual([recent.id])
    expect(forms.purge.mock.calls).toEqual([[null, 'broken'], [null, 'fine']])
    expect(failed.mock.calls.map(([, fields]) => fields?.['what'])).toEqual(['form broken'])
    // Both templates are still needed, which is no failure: they leave the trash and their projects keep working.
    expect(t.templates.trashed()).toEqual([])
    expect((await t.projects.get(t.member, kept.id)).templateVersion?.id).toBe(another.latest.id)
    t.projects.restore(t.member, recent.id)
    expect((await t.projects.get(t.member, recent.id)).templateName).toBe('Plain')
    expect(audited(t).filter((a) => a.actor_id === null).map((a) => a.action)).toEqual(['project.purged', 'template.purged', 'template.purged'])
  })
})
