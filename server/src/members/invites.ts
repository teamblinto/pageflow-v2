import { ApiError, type Id, type Invite } from '@pageflow/shared'
import type { UserRow } from '../auth/users'
import type { Db } from '../db'
import type { Services } from '../services'
import { DAY, isPast, nowIso, sha256 } from '../util'

export const INVITE_MS = 7 * DAY

export interface InviteRow {
  id: Id
  email: string
  token_hash: string
  invited_by: Id
  created_at: string
  expires_at: string
  accepted_at: string | null
  revoked_at: string | null
}
const status = (r: InviteRow): Invite['status'] => (r.accepted_at ? 'accepted' : r.revoked_at ? 'revoked' : isPast(r.expires_at) ? 'expired' : 'pending')
export const toInvite = (r: InviteRow): Invite => ({ id: r.id, email: r.email, invitedBy: r.invited_by, createdAt: r.created_at, expiresAt: r.expires_at, status: status(r) })

/** The invite behind a link. Throws `expired`, or `not_found` when it was used, revoked, replaced or never existed. */
export function openInvite(db: Db, token: string): InviteRow {
  const row = db.one<InviteRow>('SELECT * FROM invites WHERE token_hash = ?', sha256(token))
  const state = row && status(row)
  if (state === 'expired') throw new ApiError('expired', 'This invite has expired.')
  if (!row || state !== 'pending') throw new ApiError('not_found', 'This invite can’t be used.')
  return row
}

/** Turns an invite into a member, once. The address comes from the invite, never from the visitor. */
export function acceptInvite(s: Services, token: string, person: { name: string } & ({ passwordHash: string } | { googleSub: string })): UserRow {
  return s.db.tx(() => {
    const invite = openInvite(s.db, token)
    if (s.users.byEmail(invite.email)) throw new ApiError('not_found', 'This invite can’t be used.')
    s.db.run('UPDATE invites SET accepted_at = ? WHERE id = ?', nowIso(), invite.id)
    const user = s.users.create({ email: invite.email, role: 'member', ...person })
    s.audit.record(user.id, 'member.joined', { kind: 'user', id: user.id }, { inviteId: invite.id })
    s.bus.change('members', user.id)
    return user
  })
}
