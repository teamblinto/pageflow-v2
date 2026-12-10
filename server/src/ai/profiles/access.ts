import { ApiError, type AssetRef, type Id } from '@pageflow/shared'
import { rpc, type RpcArgs, type RpcMethod, type RpcResult } from '@pageflow/shared/rpc'
import { z } from 'zod'
import { assertOwner, type Actor } from '../../http/context'
import type { RpcServices, Services } from '../../services'
import { ToolError } from '../contract'

/**
 * Tools use the same methods as the web app, with the same permissions and argument limits
 * from `shared/rpc.ts`. What a tool sends can be put together from several sources, so it is
 * checked here like a request.
 */
export function call<M extends RpcMethod>(s: Services, actor: Actor, method: M, ...args: RpcArgs<M>): RpcResult<M> | Promise<RpcResult<M>> {
  // A tool that waited for something must not go on with a run that has ended.
  if (actor.signal?.aborted) throw new ToolError('This run has ended, so nothing was done.')
  const def = rpc[method]
  if (def.access === 'owner') assertOwner(actor)
  else if (def.access !== 'member') throw new Error(`${method} isn’t for tools.`)
  const parsed = def.args.safeParse(args)
  if (!parsed.success)
    throw new ApiError('invalid', 'Some of this can’t be used.', Object.fromEntries(parsed.error.issues.slice(0, 20).map((i) => [i.path.slice(1).join('.') || 'value', i.message])))
  const [group, name] = method.split('.') as [keyof RpcServices, string]
  const service = s[group] as unknown as Record<string, (...a: unknown[]) => unknown>
  return service[name]!(actor, ...parsed.data) as RpcResult<M> | Promise<RpcResult<M>>
}

/** For methods that answer at once, which is nearly all of them. What a question shows must be read in one step. */
export function ask<M extends RpcMethod>(s: Services, actor: Actor, method: M, ...args: RpcArgs<M>): RpcResult<M> {
  const result = call(s, actor, method, ...args)
  if (result instanceof Promise) throw new Error(`${method} has to answer at once.`)
  return result
}

export const id = z.string().regex(/^[\w-]{1,80}$/)
export const rev = z.number().int().min(0)
export const part = z.number().int().min(1).optional().describe('For long results. Starts at 1.')

const named = (kind: AssetRef['kind'], refId: Id, label: string): AssetRef => ({ kind, id: refId, label: label.trim() || `Untitled ${kind}` })
export const projectRef = (p: { id: Id; name: string }) => named('project', p.id, p.name)
export const formRef = (f: { id: Id; title: string }) => named('form', f.id, f.title)
export const templateRef = (t: { id: Id; name: string }) => named('template', t.id, t.name)
export const responseRef = (r: { id: Id; label: string }) => named('submission', r.id, r.label)
/** Throws when it doesn't exist or is in the trash. */
export function refOf(s: Services, actor: Actor, kind: AssetRef['kind'], refId: Id): AssetRef {
  if (kind === 'project') return projectRef(ask(s, actor, 'projects.get', refId))
  if (kind === 'form') return formRef(ask(s, actor, 'forms.get', refId))
  if (kind === 'template') return templateRef(ask(s, actor, 'templates.get', refId))
  return responseRef(ask(s, actor, 'forms.submission', refId))
}
