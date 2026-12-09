import type { HttpBindings } from '@hono/node-server'
import { ApiError, type Id, type Role } from '@pageflow/shared'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { Session } from '../auth/sessions'
import type { Core } from '../services'
import { clientIp } from './security'

/** Who does something. AI tools act as the member who started the run. */
export interface Actor {
  userId: Id
  role: Role
  name: string
  /** Set for AI tools: aborted once the run has ended, also when a member stopped it. */
  signal?: AbortSignal
}

/** One request on the app host. Only sign-in and public forms need more than the actor. */
export interface RequestContext {
  /** Throws `unauthenticated` when nobody is signed in. */
  readonly actor: Actor
  readonly maybeActor: Actor | null
  readonly session: Session | null
  readonly ip: string
  /** Signs this browser in. `fresh` means the person just typed a password or came from Google. */
  startSession: (userId: Id, o?: { fresh: boolean }) => void
  endSession: () => void
}

/** `incoming` is missing in tests that call the app without a socket. */
export interface AppEnv {
  Bindings: Partial<HttpBindings>
  Variables: { rc: RequestContext }
}

export const ownerOnly = () => new ApiError('forbidden', 'Only the owner can do this.')
export function assertOwner(actor: Actor): void {
  if (actor.role !== 'owner') throw ownerOnly()
}

/** For the last step of something that took a while: the run can be stopped and the member removed in the meantime. */
export function assertStillActing(s: Pick<Core, 'users'>, actor: Actor): void {
  if (actor.signal?.aborted) throw new ApiError('conflict', 'This was stopped, so nothing was done.')
  const user = s.users.find(actor.userId)
  // An approval can lower an owner's run to a member's rights, so fewer rights than the person has are fine.
  if (!user || (actor.role === 'owner' && user.role !== 'owner')) throw new ApiError('forbidden', 'You no longer have access to this.')
}

export function createRequestContext(s: Core, c: Context<AppEnv>): RequestContext {
  const { config, sessions, users, bus } = s
  const options = { path: '/', secure: config.secureCookies, httpOnly: true, sameSite: 'Lax' } as const
  const ip = clientIp(config, c)
  const token = getCookie(c, config.cookieName)
  let session = sessions.validate(token, ip)
  if (token && !session) deleteCookie(c, config.cookieName, options)
  const user = session && users.find(session.userId)
  let actor: Actor | null = user ? { userId: user.id, role: user.role, name: user.name } : null

  const end = () => {
    if (!session) return
    sessions.end(session.idHash)
    bus.endSession(session.idHash)
    session = actor = null
  }
  return {
    get actor() {
      if (!actor) throw new ApiError('unauthenticated', 'Sign in to continue.')
      return actor
    },
    get maybeActor() {
      return actor
    },
    get session() {
      return session
    },
    ip,
    startSession(userId, o = { fresh: true }) {
      const row = users.find(userId)
      if (!row) throw new ApiError('unauthenticated', 'Sign in to continue.')
      // A new token on every sign-in, so one that was planted earlier is worth nothing.
      end()
      const created = sessions.create({ userId, ip, userAgent: c.req.header('user-agent') ?? '', fresh: o.fresh })
      session = created.session
      actor = { userId: row.id, role: row.role, name: row.name }
      setCookie(c, config.cookieName, created.token, { ...options, expires: new Date(created.session.expiresAt) })
    },
    endSession() {
      end()
      deleteCookie(c, config.cookieName, options)
    },
  }
}
