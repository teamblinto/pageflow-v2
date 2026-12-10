import { ApiError } from '@pageflow/shared'
import { isRpcMethod, rpc, type Access, type RpcMethod } from '@pageflow/shared/rpc'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { RpcServices, Services } from '../services'
import { ownerOnly, type AppEnv, type RequestContext } from './context'
import { LIMITS, network } from './security'

/** Templates are three files of up to 1.5 MB. Visitors send only answers. */
const MEMBER_BODY = 12 * 1024 * 1024
const VISITOR_BODY = 1024 * 1024

function assertAccess(s: Services, access: Access, rc: RequestContext): void {
  if (access === 'public') return
  const { role } = rc.actor
  if (access === 'member') return
  if (role !== 'owner') throw ownerOnly()
  if (access === 'reauth' && !(rc.session && s.sessions.recentlyConfirmed(rc.session))) throw new ApiError('reauth_required', 'Confirm your password to continue.')
}

/** These act before anyone is signed in, so they get the request instead of an actor. */
const VISITOR_GROUPS = new Set(['auth', 'publicForms'])

/** Runs one declared method: rate limit, permission, arguments, service. */
export async function callRpc(s: Services, rc: RequestContext, method: RpcMethod, input: unknown): Promise<unknown> {
  const def = rpc[method]
  const who = rc.maybeActor ? `u:${rc.maybeActor.userId}` : `ip:${network(rc.ip)}`
  s.limiter.take(`all:${who}`, LIMITS[rc.maybeActor ? 'member' : 'visitor'])
  if ('limit' in def && def.limit) s.limiter.take(`${def.limit}:${who}`, LIMITS[def.limit])
  assertAccess(s, def.access, rc)
  const args = def.args.parse(input) as unknown[]
  const [group, name] = method.split('.') as [keyof RpcServices, string]
  const service = s[group] as unknown as Record<string, (...a: unknown[]) => unknown>
  return (await service[name]!(VISITOR_GROUPS.has(group) ? rc : rc.actor, ...args)) ?? null
}

export function rpcRoutes(s: Services): Hono<AppEnv> {
  const member = bodyLimit({ maxSize: MEMBER_BODY })
  const visitor = bodyLimit({ maxSize: VISITOR_BODY })
  return new Hono<AppEnv>()
    .use('*', (c, next) => (c.get('rc').maybeActor ? member(c, next) : visitor(c, next)))
    .post('/:method', async (c) => {
      const method = c.req.param('method')
      if (!isRpcMethod(method)) throw new ApiError('not_found', 'There is no such method.')
      const input = await c.req.json<unknown>().catch(() => {
        throw new ApiError('invalid', 'The request isn’t valid JSON.')
      })
      return c.json(await callRpc(s, c.get('rc'), method, input))
    })
}
