import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { setup, type TestContext } from '../../../test/helpers'
import { isoIn } from '../../util'
import { ConnectionState } from '../connection'

let t: TestContext
let state: ConnectionState
const who = { account: 'owner@example.com', plan: 'Claude Max' }
beforeEach(() => {
  t = setup()
  state = new ConnectionState('claude', t, 'Claude')
})
afterEach(async () => {
  vi.useRealTimers()
  state.stop()
  await t.cleanup()
})

test('a limit ends when the plan resets, also after a restart', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const changes: string[] = []
  t.bus.on((e) => e.kind === 'change' && changes.push(e.topic))
  state.connect(who)
  const resetsAt = isoIn(60_000)
  expect(state.limit(resetsAt)).toMatchObject({ status: 'limited', resetsAt })
  expect(new ConnectionState('claude', t, 'Claude').get()).toMatchObject({ status: 'limited', resetsAt })
  // The CLI only knows that there is a login.
  expect(state.observe(who)).toMatchObject({ status: 'limited' })
  changes.length = 0
  vi.advanceTimersByTime(62_000)
  expect(changes).toEqual(['ai'])
  expect(new ConnectionState('claude', t, 'Claude').get()).toMatchObject({ status: 'connected', resetsAt: null, ...who })
})
test('without a reset time it is tried again after a while', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  state.connect(who)
  expect(state.limit(null)).toMatchObject({ status: 'limited', resetsAt: null })
  vi.advanceTimersByTime(31 * 60_000)
  expect(state.get().status).toBe('connected')
})
test('only a new sign-in ends an expired login', () => {
  expect(state.expire().status).toBe('disconnected')
  state.connect(who)
  expect(state.observe(null)).toMatchObject({ status: 'expired', ...who })
  expect(state.observe(who).status).toBe('expired')
  expect(state.connect(who).status).toBe('connected')
  expect(state.disconnect()).toMatchObject({ status: 'disconnected', account: null })
})
