import { ApiError, MAX, type Id, type Workspace } from '@pageflow/shared'
import { emailAddress, workspaceName } from '../auth/fields'
import { OneTimeTokens } from '../auth/tokens'
import { toUser, type UserRow } from '../auth/users'
import { sendSoon } from '../email'
import { inviteEmail } from '../email/templates'
import { assertOwner, type Actor } from '../http/context'
import { invalid } from '../http/errors'
import type { Services } from '../services'
import { isoIn, newId, nowIso, randomToken, sha256 } from '../util'
import { INVITE_MS, toInvite, type InviteRow } from './invites'
import { saveWorkspaceSettings, workspaceSettings, type WorkspaceSettings } from './settings'

export const createMembers = (s: Services): Pick<Services, 'members' | 'workspace'> => ({ members: createPeople(s), workspace: createWorkspace(s) })

const OPEN = 'accepted_at IS NULL AND revoked_at IS NULL'

function createPeople(s: Services): Services['members'] {
  const { db, users, bus, audit } = s
  const tokens = new OneTimeTokens(db)

  /** The link also goes by email. When that fails, the owner still has the link to copy. */
  function deliver(actor: Actor, row: InviteRow, token: string) {
    const url = `${s.config.app.origin}/invite/${token}`
    sendSoon(s, 'invite', { to: row.email, ...inviteEmail({ url, invitedByName: actor.name, workspaceName: workspaceSettings(db).name }) })
    return { invite: toInvite(row), url }
  }

  return {
    list: () => db.all<UserRow>('SELECT * FROM users WHERE removed_at IS NULL ORDER BY joined_at, rowid').map(toUser),

    remove(actor, userId) {
      assertOwner(actor)
      db.tx(() => {
        const row = users.find(userId)
        if (!row) throw new ApiError('not_found', 'This person isn’t a member any more.')
        if (row.role === 'owner') throw new ApiError('invalid', 'The owner can’t be removed.')
        db.run('UPDATE users SET removed_at = ? WHERE id = ?', nowIso(), userId)
        s.sessions.endAll(userId)
        tokens.cancel('reset', userId)
        db.run(`UPDATE invites SET revoked_at = ? WHERE email = ? AND ${OPEN}`, nowIso(), row.email)
        audit.record(actor.userId, 'member.removed', { kind: 'user', id: userId })
        bus.endUser(userId)
        bus.change('members', userId)
      })
      s.threads.stopRuns({ userId })
      s.figma.forget(userId)
    },

    /** The newest first. A new link doesn't move an invite. */
    invites: () => db.all<InviteRow>(`SELECT * FROM invites WHERE ${OPEN} ORDER BY rowid DESC`).map(toInvite),

    invite(actor, input) {
      assertOwner(actor)
      const email = emailAddress(input)
      const token = randomToken()
      const row: InviteRow = { id: newId('inv'), email, token_hash: sha256(token), invited_by: actor.userId, created_at: nowIso(), expires_at: isoIn(INVITE_MS), accepted_at: null, revoked_at: null }
      db.tx(() => {
        if (users.byEmail(email)) throw invalid({ email: 'This person is already a member.' })
        if (db.one(`SELECT 1 FROM invites WHERE email = ? AND ${OPEN} AND expires_at > ?`, email, nowIso())) throw invalid({ email: 'This person already has an invite.' })
        // The new invite takes the place of an expired one.
        db.run(`UPDATE invites SET revoked_at = ? WHERE email = ? AND ${OPEN}`, nowIso(), email)
        db.insert('invites', { ...row })
        audit.record(actor.userId, 'member.invited', { kind: 'invite', id: row.id }, { email })
        bus.change('members')
      })
      return deliver(actor, row, token)
    },

    resendInvite(actor, inviteId) {
      assertOwner(actor)
      const token = randomToken()
      const row = db.tx(() => {
        const changed = db.run(`UPDATE invites SET token_hash = ?, created_at = ?, expires_at = ? WHERE id = ? AND ${OPEN}`, sha256(token), nowIso(), isoIn(INVITE_MS), inviteId)
        if (changed === 0) throw new ApiError('not_found', 'This invite was used or revoked.')
        audit.record(actor.userId, 'member.invite_resent', { kind: 'invite', id: inviteId })
        bus.change('members')
        return db.one<InviteRow>('SELECT * FROM invites WHERE id = ?', inviteId)!
      })
      return deliver(actor, row, token)
    },

    revokeInvite(actor, inviteId: Id) {
      assertOwner(actor)
      db.tx(() => {
        if (db.run(`UPDATE invites SET revoked_at = ? WHERE id = ? AND ${OPEN}`, nowIso(), inviteId) === 0) return
        audit.record(actor.userId, 'member.invite_revoked', { kind: 'invite', id: inviteId })
        bus.change('members')
      })
    },
  }
}

/** Only known fields, checked here because AI tools don't pass through the HTTP schema. */
function checkedSettings(s: Services, patch: Partial<WorkspaceSettings>): Partial<WorkspaceSettings> {
  const next: Partial<WorkspaceSettings> = {}
  if (patch.name !== undefined) next.name = workspaceName(patch.name)
  if (patch.logo !== undefined) {
    // Only an image stored here, never an address elsewhere.
    const file = patch.logo === null ? null : s.media.find(patch.logo.replace(/^\/media\//, ''))
    if (patch.logo !== null && (file?.url !== patch.logo || !file.mime.startsWith('image/'))) throw invalid({ logo: 'This image isn’t here any more. Upload it again.' })
    next.logo = patch.logo
  }
  if (patch.defaultPrompt !== undefined) {
    next.defaultPrompt = patch.defaultPrompt.trim()
    if (!next.defaultPrompt) throw invalid({ defaultPrompt: 'Enter a default prompt.' })
    if (next.defaultPrompt.length > MAX.defaultPrompt) throw invalid({ defaultPrompt: `Use at most ${MAX.defaultPrompt} characters.` })
  }
  if (patch.shareLinkDays !== undefined) {
    if (!Number.isInteger(patch.shareLinkDays) || patch.shareLinkDays < 1 || patch.shareLinkDays > 90) throw invalid({ shareLinkDays: 'Choose between 1 and 90 days.' })
    next.shareLinkDays = patch.shareLinkDays
  }
  if (patch.membersCanUseAi !== undefined) next.membersCanUseAi = patch.membersCanUseAi
  return next
}

function createWorkspace(s: Services): Services['workspace'] {
  const view = (): Workspace => ({ ...workspaceSettings(s.db), pageHosts: { public: s.config.public.host, private: s.config.private.host } })
  return {
    get: view,
    update(actor, patch) {
      assertOwner(actor)
      const next = checkedSettings(s, patch)
      s.db.tx(() => {
        saveWorkspaceSettings(s.db, next)
        s.bus.change('workspace')
        // Whether members can use AI is part of what the AI screens show.
        s.bus.change('ai')
      })
      return view()
    },
  }
}
