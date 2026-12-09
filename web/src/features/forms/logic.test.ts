import { ApiError, type FormDetail, type FormField, type FormSchema } from '@pageflow/shared'
import { describe, expect, it, vi } from 'vitest'
import { answerProblem, answerProblems, autocompleteFor, cleanAnswers, fileProblem, fitAnswers } from './answers'
import { DraftStore } from './draftStore'
import { convertField, findProblems, limitProblem, moveField, splitOptions, tidySchema } from './schema'

const field = (id: string, patch: Partial<FormField> = {}): FormField => ({ id, type: 'short_text', label: id, help: '', required: false, ...patch })
const schema = (...fields: FormField[]): FormSchema => ({ title: 'Brief', description: '', submitLabel: 'Send', thanksMessage: 'Thanks.', fields })

describe('editing', () => {
  it('moves within bounds only', () => {
    const s = schema(field('a'), field('b'), field('c'))
    expect(moveField(s, 'a', 2).fields.map((f) => f.id)).toEqual(['b', 'c', 'a'])
    expect(moveField(s, 'c', 0).fields.map((f) => f.id)).toEqual(['c', 'a', 'b'])
    expect(moveField(s, 'a', -1)).toBe(s)
    expect(moveField(s, 'a', 3)).toBe(s)
  })
  it('keeps what fits when the type changes', () => {
    const choice = field('a', { type: 'choice', required: true, options: ['Yes', 'No'] })
    expect(convertField(choice, 'dropdown').options).toEqual(['Yes', 'No'])
    const text = convertField(choice, 'short_text')
    expect(text).not.toHaveProperty('options')
    expect(convertField(text, 'checkboxes', ['Yes', 'No']).options).toEqual(['Yes', 'No'])
    expect(convertField(field('b', { required: true, placeholder: 'x' }), 'section')).toEqual({ id: 'b', type: 'section', label: 'b', help: '', required: false })
  })
  it('splits pasted lists', () => {
    expect(splitOptions('- Red\r\n\n2. Green\n• Blue ')).toEqual(['Red', 'Green', 'Blue'])
    expect(splitOptions('1.5 litres\n-5 degrees')).toEqual(['1.5 litres', '-5 degrees'])
  })
  it('explains what blocks publishing', () => {
    expect(findProblems(schema(field('a')))).toEqual([])
    expect(findProblems(schema(field('s', { type: 'section' }))).map((p) => p.message)).toEqual(['Add at least one question.'])
    const broken = schema(field('a', { label: ' ' }), field('b', { type: 'choice', options: ['One', ' '] }), field('c', { type: 'dropdown', options: ['One', 'one '] }))
    expect(findProblems(broken).map((p) => p.fieldId)).toEqual(['a', 'b', 'c'])
  })
  it('names the text that is too long to save', () => {
    expect(limitProblem(schema(field('a')))).toBeNull()
    expect(limitProblem({ ...schema(), description: 'x'.repeat(5001) })).toBe('The introduction is too long. Use at most 5,000 characters. This has 5,001.')
    expect(limitProblem(schema(field('a'), field('Budget', { help: 'x'.repeat(2001) })))).toContain('The help text of “Budget” is too long.')
    expect(limitProblem(schema(field('Size', { type: 'choice', options: ['S', 'x'.repeat(301)] })))).toContain('“Size”: Option 2 is too long.')
    expect(limitProblem(schema(field('Size', { type: 'choice', options: Array<string>(101).fill('S') })))).toContain('Use at most 100 options.')
    expect(limitProblem(schema(...Array.from({ length: 101 }, (_, i) => field(`q${i}`))))).toContain('up to 100 questions')
  })
  it('tidies only when needed', () => {
    const clean = schema(field('a'))
    expect(tidySchema(clean)).toBe(clean)
    const tidy = tidySchema({ ...schema(field('a', { type: 'choice', options: ['One ', '', 'Two'] })), submitLabel: ' ' })
    expect(tidy.fields[0]?.options).toEqual(['One', 'Two'])
    expect(tidy.submitLabel).toBe('Send')
  })
})

describe('answering', () => {
  it('checks each type', () => {
    const problem = (type: FormField['type'], value: string) => answerProblem(field('a', { type }), value)
    for (const [type, good, bad] of [
      ['email', 'a@b.co', 'a@b'],
      ['url', 'example.com/x', 'example'],
      ['url', 'https://example.com', 'javascript:alert(1)'],
      ['phone', '+44 20 7946 0000', '12'],
      ['number', '1,250.50', 'ten'],
    ] as const) {
      expect(problem(type, good)).toBeNull()
      expect(problem(type, bad)).not.toBeNull()
    }
    expect(problem('email', '')).toBeNull()
    expect(Object.keys(answerProblems(schema(field('a', { required: true }), field('b', { type: 'section', required: true })), { a: '  ' }))).toEqual(['a'])
  })
  it('sends clean answers', () => {
    const s = schema(field('a'), field('link', { type: 'url' }), field('gone'))
    expect(cleanAnswers(s, { a: ' x ', link: 'example.com', gone: '', old: 'y' })).toEqual({ a: 'x', link: 'https://example.com' })
    expect(cleanAnswers(s, { link: 'HTTPS://example.com' })).toEqual({ link: 'https://example.com' })
  })
  it('restores only answers that still fit', () => {
    const s = schema(field('a'), field('c', { type: 'choice', options: ['Yes'] }), field('m', { type: 'checkboxes', options: ['x', 'y'] }), field('f', { type: 'file' }))
    expect(fitAnswers(s, { a: 'hi', c: 'No', m: ['x', 'z'], f: [{ name: 1 }], old: 'q' })).toEqual({ a: 'hi', m: ['x'] })
    expect(fitAnswers(s, 'nonsense')).toEqual({})
  })
  it('guesses autofill and checks files', () => {
    expect(autocompleteFor(field('a', { label: 'Business name' }))).toBe('organization')
    expect(autocompleteFor(field('a', { label: 'Event name' }))).toBeUndefined()
    expect(fileProblem({ type: 'image/png', size: 10 })).toBeNull()
    expect(fileProblem({ type: 'image/heic', size: 10 })).not.toBeNull()
    expect(fileProblem({ type: 'image/png', size: 6 * 1024 * 1024 })).not.toBeNull()
  })
})

describe('autosave', () => {
  const start = schema(field('a'))
  const titled = (title: string) => (d: FormSchema) => ({ ...d, title })
  const server = () => {
    const row = { draft: start, rev: 1 }
    const save = vi.fn(async (input: { rev: number; draft: FormSchema }) => {
      await Promise.resolve()
      if (input.rev !== row.rev) throw new ApiError('conflict', 'Changed')
      Object.assign(row, { draft: input.draft, rev: row.rev + 1 })
      return { ...row } as FormDetail
    })
    return { row, save, store: new DraftStore({ ...row }, save) }
  }
  it('saves edits made while a save is running', async () => {
    const { store, save, row } = server()
    store.edit(titled('One'))
    const done = store.flush()
    store.edit(titled('Two'))
    expect(await done).toBe(true)
    expect(save).toHaveBeenCalledTimes(2)
    expect(row.draft.title).toBe('Two')
    expect(store.get().status).toBe('saved')
  })
  it('keeps edits after a failure and can retry', async () => {
    const { store, save, row } = server()
    save.mockRejectedValueOnce(new ApiError('network', 'Offline'))
    store.edit(titled('One'))
    expect(await store.flush()).toBe(false)
    expect(store.get()).toMatchObject({ status: 'failed', error: 'Offline', draft: { title: 'One' } })
    expect(await store.flush()).toBe(true)
    expect(row.draft.title).toBe('One')
  })
  it('adopts other people’s edits only when nothing is unsaved', async () => {
    const { store, row } = server()
    Object.assign(row, { draft: titled('Theirs')(start), rev: 2 })
    store.receive({ ...row })
    expect(store.get().draft.title).toBe('Theirs')
    store.edit(titled('Mine'))
    Object.assign(row, { draft: titled('Theirs again')(start), rev: 3 })
    store.receive({ ...row })
    expect(store.get().draft.title).toBe('Mine')
    expect(await store.flush()).toBe(false)
    expect(store.get()).toMatchObject({ status: 'conflict', draft: { title: 'Mine' } })
    expect(await store.keepMine({ ...row })).toBe(true)
    expect(row.draft.title).toBe('Mine')
  })
})
