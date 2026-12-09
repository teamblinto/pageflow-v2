import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ApiError, type ApiErrorCode } from '@pageflow/shared'
import type { RpcArgs, RpcMethod, RpcResult } from '@pageflow/shared/rpc'
import type { Hono } from 'hono'
import type { AiProvider } from '../src/ai/contract'
import { openData } from '../src/boot'
import { loadConfig, type Config } from '../src/config'
import { createApp } from '../src/http/app'
import type { Actor, AppEnv } from '../src/http/context'
import { silentLogger } from '../src/log'
import { createCore, createServices, type Services } from '../src/services'

export const APP = 'https://pageflow.test'
export const PUBLIC = 'https://preview.test'
export const PRIVATE = 'https://pf.test'

export interface TestContext extends Services {
  app: Hono<AppEnv>
  /** The owner and a member, both already in the workspace. */
  owner: Actor
  member: Actor
  cleanup: () => Promise<void>
}

export function testConfig(dir: string, env: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'production',
    PAGEFLOW_APP_URL: APP,
    PAGEFLOW_PUBLIC_URL: PUBLIC,
    PAGEFLOW_PRIVATE_URL: PRIVATE,
    PAGEFLOW_DATA_DIR: join(dir, 'data'),
    PAGEFLOW_HOME_DIR: join(dir, 'home'),
    PAGEFLOW_DISK_MIN_FREE_MB: '0',
    ...env,
  })
}
export function tempDir(): { dir: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'pageflow-'))
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) }
}

/** Real services on a real database in a temporary folder. `replace` swaps modules a test isn't about. */
export function setup(o: { env?: Record<string, string>; replace?: Partial<Services>; providers?: AiProvider[] } = {}): TestContext {
  const { dir, remove } = tempDir()
  const db = openData(testConfig(dir, o.env), silentLogger)
  const s = createServices(createCore({ config: testConfig(dir, o.env), log: silentLogger, db, providers: o.providers ?? null }), o.replace)
  const actor = (role: 'owner' | 'member', name: string): Actor => ({ userId: s.users.create({ name, email: `${role}@pageflow.test`, role }).id, role, name })
  return Object.assign(s, {
    app: createApp(s),
    owner: actor('owner', 'Olive Owner'),
    member: actor('member', 'Max Member'),
    cleanup: async () => {
      await s.lifecycle.stop(5000)
      db.close()
      remove()
    },
  })
}

/** A cookie header for this person, as if they had just signed in. */
export function cookieFor(t: Services, actor: Actor, o: { fresh?: boolean } = {}): string {
  return `${t.config.cookieName}=${t.sessions.create({ userId: actor.userId, ip: '', userAgent: 'test', fresh: o.fresh ?? true }).token}`
}

/** A request to one of the three hosts, like a browser on our own page would send it. */
export async function request(t: TestContext, url: string, o: { method?: string; as?: Actor | null; cookie?: string; headers?: Record<string, string>; body?: BodyInit; ip?: string } = {}): Promise<Response> {
  const { host, origin } = new URL(url)
  const cookie = o.cookie ?? (o.as ? cookieFor(t, o.as) : undefined)
  const headers = { host, origin, ...(cookie ? { cookie } : {}), ...o.headers }
  const env = { incoming: { socket: { remoteAddress: o.ip ?? '10.0.0.5' } } } as unknown as AppEnv['Bindings']
  return t.app.request(url, { method: o.method ?? 'GET', headers, ...(o.body === undefined ? {} : { body: o.body }) }, env)
}

/** Calls a method over HTTP. Rejects with the `ApiError` the web app would see. */
export async function call<M extends RpcMethod>(t: TestContext, as: Actor | string | null, method: M, ...args: RpcArgs<M>): Promise<RpcResult<M>> {
  const who = typeof as === 'string' ? { cookie: as } : { as }
  const res = await request(t, `${APP}/api/rpc/${method}`, { method: 'POST', body: JSON.stringify(args), headers: { 'content-type': 'application/json' }, ...who })
  const body = (await res.json()) as unknown
  if (res.ok) return body as RpcResult<M>
  const { error } = body as { error: { code: ApiErrorCode; message: string; fields: Record<string, string> } }
  throw new ApiError(error.code, error.message, error.fields)
}

/** The `name=value` of a cookie the response sets. */
export const cookieFrom = (res: Response): string => res.headers.getSetCookie()[0]?.split(';')[0] ?? ''
