import { ApiError, type Id, type User } from '@pageflow/shared'
import type { Hono } from 'hono'
import { sendSoon } from '../email'
import { resetEmail } from '../email/templates'
import type { AppEnv, RequestContext } from '../http/context'
import { invalid } from '../http/errors'
import { acceptInvite, openInvite } from '../members/invites'
import { saveWorkspaceSettings, workspaceSettings } from '../members/settings'
import type { Services } from '../services'
import { DAY, HOUR } from '../util'
import { emailAddress, personName, workspaceName } from './fields'
import { googleRoutes, type Fetch } from './google'
import { assertNewPassword, hashPassword, verifyPassword } from './passwords'
import { Throttle } from './throttle'
import { OneTimeTokens } from './tokens'
import { toUser, type UserRow } from './users'

const SETUP_MS = DAY
const RESET_MS = HOUR

const setupExpired = () => new ApiError('expired', 'This setup link has expired or was already used.')
const resetExpired = () => new ApiError('expired', 'This reset link has expired or was already used.')
const signedOut = () => new ApiError('unauthenticated', 'Sign in to continue.')

/** Google's two redirects: /api/auth/google/start and /api/auth/google/callback. */
export const authRoutes = (s: Services, fetcher: Fetch = fetch): Hono<AppEnv> => googleRoutes(s, fetcher)

export function createAuth(s: Services): Services['auth'] {
  const { db, users, sessions, bus, audit, log, config } = s
  const tokens = new OneTimeTokens(db)
  const throttle = new Throttle(s)
  s.lifecycle.every('expired links', HOUR, () => void tokens.purgeExpired())

  const self = (rc: RequestContext): UserRow => {
    const user = users.find(rc.actor.userId)
    if (!user) throw signedOut()
    return user
  }
  function signedIn(rc: RequestContext, userId: Id): User {
    rc.startSession(userId)
    return toUser(users.find(userId)!)
  }
  /** Ends sessions and closes their sockets. `except` is the one in use. */
  function endSessions(userId: Id, except?: string): void {
    for (const session of sessions.endAll(userId, except)) bus.endSession(session)
  }
  /** The member a reset link belongs to. */
  function resetting(token: string): UserRow {
    const userId = tokens.find('reset', token)?.userId
    const user = userId && users.find(userId)
    if (!user) throw resetExpired()
    return user
  }
  function sendReset(email: string): void {
    const user = users.byEmail(email)
    if (!user) return
    // Earlier links keep working. Otherwise a stranger could keep cancelling the one a member is about to use.
    const token = tokens.issue('reset', user.id, RESET_MS)
    sendSoon(s, 'password reset', { to: user.email, ...resetEmail({ url: `${config.app.origin}/reset-password/${token}`, email: user.email }) })
  }

  return {
    setupLink: () =>
      db.tx(() => {
        if (users.owner()) return null
        tokens.cancel('setup', null)
        return `${config.app.origin}/setup/${tokens.issue('setup', null, SETUP_MS)}`
      }),

    me: (rc) => (rc.maybeActor ? toUser(self(rc)) : null),
    methods: () => ({ google: config.google !== null }),

    checkSetupToken(_rc, token) {
      if (users.owner() || !tokens.find('setup', token)) throw setupExpired()
      return { workspaceName: workspaceSettings(db).name }
    },
    async createOwner(rc, input) {
      if (users.owner() || !tokens.find('setup', input.token)) throw setupExpired()
      const workspace = workspaceName(input.workspaceName, 'workspaceName')
      const name = personName(input.name)
      const email = emailAddress(input.email)
      assertNewPassword(input.password)
      const passwordHash = await hashPassword(input.password)
      const owner = db.tx(() => {
        if (users.owner() || !tokens.use('setup', input.token)) throw setupExpired()
        const user = users.create({ name, email, role: 'owner', passwordHash })
        saveWorkspaceSettings(db, { name: workspace })
        audit.record(user.id, 'workspace.created', { kind: 'user', id: user.id })
        // In the same step: if this fails, the link still works.
        s.templates.addSamples(user.id)
        return user
      })
      return signedIn(rc, owner.id)
    },

    async signIn(rc, { email, password }) {
      const user = users.byEmail(email)
      throttle.signIn(rc.ip, email, user?.id ?? null)
      const matches = await verifyPassword(password, user?.password_hash ?? null)
      // The password may have been changed or the member removed while this one was being checked.
      if (!user || !matches || users.find(user.id)?.password_hash !== user.password_hash) throw new ApiError('invalid', 'That email and password don’t match.')
      return signedIn(rc, user.id)
    },
    signOut: (rc) => rc.endSession(),

    requestPasswordReset(_rc, input) {
      const email = input.trim().toLowerCase()
      if (!throttle.allowsReset(email)) return
      // Everything that depends on the account happens after the answer, so its timing says nothing.
      setImmediate(() => {
        try {
          sendReset(email)
        } catch (err) {
          log.error('a password reset wasn’t sent', { err })
        }
      })
    },
    checkResetToken: (_rc, token) => ({ email: resetting(token).email }),
    async resetPassword(rc, { token, password }) {
      resetting(token)
      assertNewPassword(password)
      const passwordHash = await hashPassword(password)
      const userId = db.tx(() => {
        const { id } = resetting(token)
        tokens.use('reset', token)
        tokens.cancel('reset', id)
        db.run('UPDATE users SET password_hash = ? WHERE id = ?', passwordHash, id)
        endSessions(id)
        audit.record(id, 'member.password_reset', { kind: 'user', id })
        return id
      })
      return signedIn(rc, userId)
    },

    getInvite(_rc, token) {
      const invite = openInvite(db, token)
      const inviter = db.one<{ name: string }>('SELECT name FROM users WHERE id = ?', invite.invited_by)
      const workspace = workspaceSettings(db)
      return { email: invite.email, workspaceName: workspace.name, workspaceLogo: workspace.logo, invitedByName: inviter?.name ?? 'The owner', expiresAt: invite.expires_at }
    },
    async acceptInvite(rc, { token, name: input, password }) {
      openInvite(db, token)
      const name = personName(input)
      assertNewPassword(password)
      const passwordHash = await hashPassword(password)
      return signedIn(rc, acceptInvite(s, token, { name, passwordHash }).id)
    },

    updateProfile(rc, input) {
      const { id } = self(rc)
      const name = personName(input.name)
      db.tx(() => {
        db.run('UPDATE users SET name = ? WHERE id = ?', name, id)
        bus.change('session', null, id)
        bus.change('members', id)
      })
      return toUser(self(rc))
    },

    async changePassword(rc, { current, next }) {
      const user = self(rc)
      const { session } = rc
      if (!session) throw signedOut()
      if (user.password_hash !== null) {
        throttle.confirm(user.id)
        if (!(await verifyPassword(current, user.password_hash))) throw invalid({ current: 'That isn’t your current password.' })
      } else if (!sessions.recentlyConfirmed(session)) {
        // Without this, a borrowed session could give itself a password and pass every later check.
        throw new ApiError('reauth_required', 'Sign out and sign in with Google again, then add a password within 10 minutes.')
      }
      assertNewPassword(next, 'next')
      const passwordHash = await hashPassword(next)
      db.tx(() => {
        // A reset or removal in the meantime wins.
        if (!sessions.isLive(session.idHash)) throw signedOut()
        if (self(rc).password_hash !== user.password_hash) throw new ApiError('conflict', 'Your password was just changed somewhere else. Try again.')
        db.run('UPDATE users SET password_hash = ? WHERE id = ?', passwordHash, user.id)
        tokens.cancel('reset', user.id)
        endSessions(user.id, session.idHash)
        audit.record(user.id, 'member.password_changed', { kind: 'user', id: user.id })
        bus.change('session', null, user.id)
      })
    },

    async reauthenticate(rc, password) {
      const user = self(rc)
      const { session } = rc
      if (!session) throw signedOut()
      if (user.password_hash === null) throw invalid({ password: 'This account has no password. Add one in Profile first.' })
      throttle.confirm(user.id)
      if (!(await verifyPassword(password, user.password_hash))) throw invalid({ password: 'That isn’t your password.' })
      sessions.confirmIdentity(session.idHash)
    },
  }
}
