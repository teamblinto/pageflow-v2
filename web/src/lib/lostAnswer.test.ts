import { ApiError } from '@pageflow/shared'
import { describe, expect, it } from 'vitest'
import { surviveLostAnswer } from './lostAnswer'
import { same } from './same'

const offline = () => new ApiError('network', 'Offline')
function setup() {
  const server = { rev: 1, value: 'a', loseAnswer: false, down: false }
  const write = (rev: number, value: string) => {
    if (server.down) return Promise.reject(offline())
    if (rev !== server.rev) return Promise.reject(new ApiError('conflict', 'Changed'))
    Object.assign(server, { rev: rev + 1, value })
    return server.loseAnswer ? Promise.reject(offline()) : Promise.resolve(server.rev)
  }
  return { server, save: surviveLostAnswer({ save: write, load: () => Promise.resolve({ ...server }), has: (now, value: string) => now.value === value }) }
}

describe('surviveLostAnswer', () => {
  it('continues after a save whose answer was lost', async () => {
    const { server, save } = setup()
    server.loseAnswer = true
    await expect(save(1, 'ab')).rejects.toMatchObject({ code: 'network' })
    server.loseAnswer = false
    expect(await save(1, 'abc')).toBe(3)
    expect(server.value).toBe('abc')
  })
  it('still reports a conflict with somebody else', async () => {
    const { server, save } = setup()
    server.down = true
    await expect(save(1, 'ab')).rejects.toMatchObject({ code: 'network' })
    Object.assign(server, { down: false, rev: 2, value: 'theirs' })
    await expect(save(1, 'abc')).rejects.toMatchObject({ code: 'conflict' })
    expect(server.value).toBe('theirs')
  })
})

it('compares JSON whatever the order of keys', () => {
  expect(same({ a: 1, b: [{ c: null }] }, { b: [{ c: null }], a: 1 })).toBe(true)
  expect(same({ a: 1, b: undefined }, { a: 1 })).toBe(true)
  expect(same([1, 2], [2, 1])).toBe(false)
  expect(same([], {})).toBe(false)
  expect(same({ a: null }, {})).toBe(false)
})
