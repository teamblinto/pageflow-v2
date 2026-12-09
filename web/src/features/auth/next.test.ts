import { describe, expect, it } from 'vitest'
import { isServerPath, safeNext } from './next'

describe('safeNext', () => {
  it.each(['/', '/projects/p1/setup?step=review#top', '/open/harbour-and-oak'])('accepts %s', (path) => expect(safeNext(path)).toBe(path))
  it.each(['//evil.example', '/\\evil.example', '/\t/evil.example', '/.//evil.example', '/a/..//evil.example', 'https://evil.example', 'javascript:alert(1)', 'projects', '', undefined])('refuses %j', (path) => expect(safeNext(path)).toBeUndefined())
})

it('knows which addresses the server answers', () => {
  expect(['/open/a', '/media/x.png', '/', '/opening', '/projects/open/'].map(isServerPath)).toEqual([true, true, false, false, false])
})
