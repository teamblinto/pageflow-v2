import { rpc, type RpcMethod } from '@pageflow/shared/rpc'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { APP, cookieFor, request, setup, type TestContext } from './helpers'

/** Every method answers with its own name, so what is tested here is only who gets through. */
const reached: string[] = []
const echo = (group: string) => new Proxy({}, { get: (_t, name) => () => void reached.push(`${group}.${String(name)}`) })
const groups = [...new Set(Object.keys(rpc).map((m) => m.split('.')[0]!))]

let t: TestContext
beforeAll(() => {
  t = setup({ env: { NODE_ENV: 'test', PAGEFLOW_RATE_LIMIT_SCALE: '1000' }, replace: Object.fromEntries(groups.map((g) => [g, echo(g)])) })
})
afterAll(() => t.cleanup())

/** Wrong arguments on purpose: permission is checked first, so an allowed caller gets `invalid`. */
const WRONG = JSON.stringify([{ nonsense: true }, 1, 2, 3])
async function outcome(method: RpcMethod, cookie?: string): Promise<string> {
  const res = await request(t, `${APP}/api/rpc/${method}`, { method: 'POST', body: WRONG, ...(cookie ? { cookie } : {}) })
  return ((await res.json()) as { error: { code: string } }).error.code
}

describe('permission matrix', () => {
  const allowed = {
    public: ['visitor', 'member', 'owner', 'confirmed owner'],
    member: ['member', 'owner', 'confirmed owner'],
    owner: ['owner', 'confirmed owner'],
    reauth: ['confirmed owner'],
  }
  it.each(Object.keys(rpc) as RpcMethod[])('%s', async (method) => {
    const people = {
      visitor: undefined,
      member: cookieFor(t, t.member),
      owner: cookieFor(t, t.owner, { fresh: false }),
      'confirmed owner': cookieFor(t, t.owner),
    }
    for (const [who, cookie] of Object.entries(people)) {
      const code = await outcome(method, cookie)
      if (allowed[rpc[method].access].includes(who)) expect(code, who).toBe('invalid')
      else expect(code, who).toBe(who === 'visitor' ? 'unauthenticated' : who === 'member' ? 'forbidden' : 'reauth_required')
    }
    expect(reached).toEqual([])
  })

  it('keeps the public surface as small as the architecture says', () => {
    const open = Object.entries(rpc).filter(([, d]) => d.access === 'public').map(([m]) => m.split('.')[0])
    expect(new Set(open)).toEqual(new Set(['auth', 'publicForms']))
  })

  it('reaches no service through a name that isn’t declared', async () => {
    for (const name of ['auth.setupLink', 'projects.writeContent', 'forms.constructor', 'db.run', '__proto__', 'toString']) {
      const res = await request(t, `${APP}/api/rpc/${name}`, { method: 'POST', body: '[]', as: t.owner })
      expect(res.status, name).toBe(404)
    }
    expect(reached).toEqual([])
  })
})
