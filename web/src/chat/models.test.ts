import type { ModelOption } from '@pageflow/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { formatDuration, formatTokens } from '@/lib/format'
import { chooseModel, effortLabel, remembered, shortLabel, toChoice } from './models'

const model = (id: string, patch: Partial<ModelOption> = {}): ModelOption => ({ id, provider: 'p', label: id, description: '', available: true, isDefault: false, efforts: [], defaultEffort: null, fastMode: false, more: false, ...patch })

it('chooses the first wanted model that works, then the default, then any', () => {
  const models = [model('a'), model('b', { isDefault: true }), model('c', { available: false })]
  expect(chooseModel(models, ['a', 'b'])?.id).toBe('a')
  expect(chooseModel(models, [null, 'gone', 'c', 'a'])?.id).toBe('a')
  expect(chooseModel(models, ['gone', undefined])?.id).toBe('b')
  expect(chooseModel([model('a'), model('b', { isDefault: true, available: false })], ['b'])?.id).toBe('a')
  expect(chooseModel([model('a', { available: false })], ['a'])).toBeUndefined()
  // An older conversation knows it by the id it had.
  expect(chooseModel([model('a', { isDefault: true }), model('b-9', { alias: 'b' })], ['b'])?.id).toBe('b-9')
  expect(chooseModel(undefined, ['a'])).toBeUndefined()
})

it('sends only what the model offers and what isn’t its default', () => {
  const m = model('a', { efforts: ['low', 'high'], defaultEffort: 'high', fastMode: true })
  expect(toChoice(m, { effort: 'low', fast: true })).toEqual({ modelId: 'a', effort: 'low', fast: true })
  expect(toChoice(m, { effort: 'high', fast: false })).toEqual({ modelId: 'a' })
  expect(toChoice(model('b'), { effort: 'low', fast: true })).toEqual({ modelId: 'b' })
})

it('makes the providers’ words readable', () => {
  expect(['low', 'xhigh', 'very_deep'].map(effortLabel)).toEqual(['Low', 'Extra high', 'Very deep'])
  expect([shortLabel('Claude Opus', 'Claude'), shortLabel('Codex', 'Codex'), shortLabel('Opus')]).toEqual(['Opus', 'Codex', 'Opus'])
})

it('formats tokens and time left', () => {
  expect([0, 999, 1000, 1540, 9960, 42_300, 999_600, 1_000_000, 1_250_000].map(formatTokens)).toEqual(['0', '999', '1k', '1.5k', '10k', '42k', '1m', '1m', '1.3m'])
  const minute = 60_000
  expect([1, 5 * minute, 60 * minute, 125 * minute, 1440 * minute + minute, 76 * 60 * minute].map(formatDuration)).toEqual(['1m', '5m', '1h', '2h 5m', '1d', '3d 4h'])
})

describe('what the browser remembers', () => {
  beforeEach(() => localStorage.clear())
  it('keeps options per model', () => {
    remembered.setModel('a')
    remembered.setOptions('a', { effort: 'low', fast: true })
    remembered.setOptions('b', { effort: null, fast: false })
    expect([remembered.model(), remembered.options('a'), remembered.options('c')]).toEqual(['a', { effort: 'low', fast: true }, { effort: null, fast: false }])
  })
  it('survives damaged and blocked storage', () => {
    localStorage.setItem('pf-model', '{')
    localStorage.setItem('pf-model-options', '{"a":{"effort":3,"fast":"yes"},"b":null}')
    expect([remembered.model(), remembered.options('a'), remembered.options('b')]).toEqual([null, { effort: null, fast: false }, { effort: null, fast: false }])
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    expect(() => remembered.setModel('a')).not.toThrow()
    blocked.mockRestore()
  })
})
