import type { LimitWindow } from '@pageflow/shared'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { setup, type TestContext } from '../../../test/helpers'
import { isoIn, MINUTE } from '../../util'
import { Catalog, MAX_AGE_MS, MIN_AGE_MS, type Found } from '../catalog'
import { ConnectionState } from '../connection'
import type { KnownModel } from '../contract'

let t: TestContext
let state: ConnectionState
let catalog: Catalog
let asked: number
let answer: () => Promise<Found>
let changes: number
const model = (id: string): KnownModel => ({ id, provider: 'claude', label: id, description: '', isDefault: true, efforts: [], defaultEffort: null, fastMode: false, more: false })
const session = (usedPercent: number, resetsAt: string | null = isoIn(60 * MINUTE)): LimitWindow => ({ id: 'five_hour', label: 'Session', usedPercent, resetsAt, planWide: true })
const weekly: LimitWindow = { id: 'seven_day', label: 'Weekly', usedPercent: 10, resetsAt: null, planWide: true }
const create = () => new Catalog('claude', t, { connection: () => state.get(), ask: () => (asked++, answer()), fallback: [model('fallback')] })
const ids = () => catalog.models().map((m) => m.id)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  t = setup()
  state = new ConnectionState('claude', t, 'Claude')
  state.connect({ account: 'owner@example.com', plan: 'Claude Max' })
  asked = changes = 0
  answer = () => Promise.resolve({ models: [model('a')], limits: [session(20)] })
  catalog = create()
  t.bus.on((e) => void (e.kind === 'change' && e.topic === 'ai' && changes++))
})
afterEach(async () => {
  vi.useRealTimers()
  state.stop()
  await t.cleanup()
})

test('one question at a time, and not again while the answer is fresh', async () => {
  const gate = Promise.withResolvers<Found>()
  answer = () => gate.promise
  expect(ids()).toEqual(['fallback'])
  expect(catalog.limits()).toEqual({ provider: 'claude', windows: [], checkedAt: null, problem: null })
  const both = Promise.all([catalog.discover(0), catalog.discover(0)])
  gate.resolve({ models: [model('a')], limits: [weekly] })
  await both
  expect([asked, ids()]).toEqual([1, ['a']])
  expect(catalog.limits()).toMatchObject({ windows: [weekly], checkedAt: expect.any(String) as string, problem: null })
  await catalog.discover(MAX_AGE_MS)
  await catalog.discover(MIN_AGE_MS)
  expect(asked).toBe(1)

  // The same answer is no news.
  changes = 0
  vi.advanceTimersByTime(MIN_AGE_MS)
  await catalog.discover(MIN_AGE_MS)
  expect([asked, changes]).toEqual([2, 0])
  // Another process starts with what this one found.
  expect(create().models()).toEqual([model('a')])
  expect(create().limits().windows).toEqual([weekly])
})
test('a failure keeps what was known and isn’t repeated at once', async () => {
  await catalog.discover(0)
  const { windows, checkedAt } = catalog.limits()
  answer = () => Promise.reject(new Error('no network'))
  vi.advanceTimersByTime(MAX_AGE_MS)
  await catalog.discover(MAX_AGE_MS)
  await catalog.discover(MAX_AGE_MS)
  expect(asked).toBe(2)
  expect(ids()).toEqual(['a'])
  expect(catalog.limits()).toEqual({ provider: 'claude', windows, checkedAt, problem: 'failed' })
})
test('numbers belong to one sign-in', async () => {
  await catalog.discover(0)
  const gate = Promise.withResolvers<Found>()
  answer = () => gate.promise
  const late = catalog.discover(0)
  vi.advanceTimersByTime(1000)
  state.connect({ account: 'other@example.com', plan: null })
  gate.resolve({ models: [model('old')], limits: [session(99)] })
  await late
  // The models go on working until the new account has answered.
  expect(ids()).toEqual(['a'])
  expect(catalog.limits()).toMatchObject({ windows: [], checkedAt: null })
  answer = () => Promise.resolve({ models: [model('b')], limits: 'unsupported' })
  await catalog.discover(MAX_AGE_MS)
  expect(ids()).toEqual(['b'])
  expect(catalog.limits()).toMatchObject({ windows: [], problem: 'unsupported' })
  state.disconnect()
  asked = 0
  await catalog.discover(0)
  expect(asked).toBe(0)
})
test('a window that has reset is neither shown nor believed', async () => {
  answer = () => Promise.resolve({ models: null, limits: [session(100, isoIn(MINUTE)), weekly, { ...weekly, id: 'one_model', usedPercent: 100, resetsAt: isoIn(1), planWide: false }] })
  await catalog.discover(0)
  expect(catalog.fullUntil()).toBe(isoIn(MINUTE))
  vi.advanceTimersByTime(MINUTE + 1)
  expect(catalog.limits().windows).toEqual([weekly])
  expect(catalog.fullUntil()).toBeNull()
  // It is also a reason to ask before the usual time.
  await catalog.discover(MAX_AGE_MS)
  expect(asked).toBe(2)
})
test('numbers that come with a reply', async () => {
  catalog.observe([session(30)])
  expect(catalog.limits()).toMatchObject({ windows: [session(30)], checkedAt: expect.any(String) as string })
  // An account that may not ask for them still has these.
  answer = () => Promise.resolve({ models: null, limits: 'unsupported' })
  await catalog.discover(0)
  expect(catalog.limits()).toMatchObject({ windows: [session(30)], problem: null })
  answer = () => Promise.resolve({ models: null, limits: [session(31), weekly] })
  await catalog.discover(0)
  const { checkedAt } = catalog.limits()
  vi.advanceTimersByTime(MINUTE)
  const now = session(40)
  catalog.observe([now])
  expect(catalog.limits()).toEqual({ provider: 'claude', windows: [now, weekly], checkedAt, problem: null })
})
