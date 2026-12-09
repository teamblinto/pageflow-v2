import type { Id, Role, User } from '@pageflow/shared'
import type { Db } from '../db'
import { newId, nowIso } from '../util'

export interface UserRow {
  id: Id
  email: string
  name: string
  role: Role
  password_hash: string | null
  google_sub: string | null
  joined_at: string
  last_active_at: string | null
  removed_at: string | null
}

export const toUser = (r: UserRow): User => ({
  id: r.id,
  name: r.name,
  email: r.email,
  role: r.role,
  joinedAt: r.joined_at,
  lastActiveAt: r.last_active_at,
  hasPassword: r.password_hash !== null,
})

/** Rows in `users`. Rules about who may change them live in the auth and members services. */
export class Users {
  constructor(private readonly db: Db) {}

  /** Removed members keep their row, so old work still shows a name. This finds only current ones. */
  find(id: Id): UserRow | undefined {
    return this.db.one<UserRow>('SELECT * FROM users WHERE id = ? AND removed_at IS NULL', id)
  }
  byEmail(email: string): UserRow | undefined {
    return this.db.one<UserRow>('SELECT * FROM users WHERE email = ? AND removed_at IS NULL', email.trim().toLowerCase())
  }
  owner(): UserRow | undefined {
    return this.db.one<UserRow>("SELECT * FROM users WHERE role = 'owner' AND removed_at IS NULL")
  }
  create(input: { email: string; name: string; role: Role; passwordHash?: string | null; googleSub?: string | null }): UserRow {
    const row: UserRow = {
      id: newId('u'),
      email: input.email.trim().toLowerCase(),
      name: input.name.trim(),
      role: input.role,
      password_hash: input.passwordHash ?? null,
      google_sub: input.googleSub ?? null,
      joined_at: nowIso(),
      last_active_at: nowIso(),
      removed_at: null,
    }
    this.db.insert('users', { ...row })
    return row
  }
}
