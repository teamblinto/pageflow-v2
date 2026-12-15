import {
  adaptContent,
  answersToBrief,
  ApiError,
  blankTemplate,
  checkPage,
  readTemplate,
  renderPage,
  validateTemplate,
  type AiConnection,
  type ApiClient,
  type ChangeEvent,
  type FigmaConnection,
  type FormSchema,
  type Id,
  type InvitePreview,
  type PreviewSource,
  type TemplateFiles,
  type Topic,
  type User,
} from '@pageflow/shared'
import { addUserMessage, assertAiAvailable, buildModel, connections, decide, limits, liveThread, models, queueRun, startBuild, startChat, startRefine, stopRun, sweep, watchThread } from './ai'
import type { Db, InviteRow, UserRow } from './db'
import { network, pace } from './dev'
import { mockRoadmap } from './roadmap'
import {
  addShareLink,
  applyLink,
  formDetail,
  getForm,
  getProject,
  getTemplate,
  getThread,
  linkView,
  listForms,
  listProjects,
  listSubmissions,
  listTemplates,
  moveToTrash,
  nowIso,
  projectDetail,
  publish,
  settleStatus,
  slugProblem,
  submissionView,
  suggestSlug,
  templateDetail,
  threadDetail,
  threadSummary,
  TRASH_DAYS,
  uid,
  unpublish,
  versionFor,
  writeContent,
} from './services'
import { emit, onChange, read, write } from './store'

const DAY = 86_400_000
const SESSION = 'pf-mock-session'
const MAX_UPLOAD = 5 * 1024 * 1024

const session = {
  get: () => localStorage.getItem(SESSION),
  set: (id: Id | null) => {
    if (id) localStorage.setItem(SESSION, id)
    else localStorage.removeItem(SESSION)
    emit({ topic: 'session', id: null })
  },
}
const toUser = ({ password: _password, removedAt: _removedAt, ...user }: UserRow): User => user
const ev = (topic: Topic, id: Id | null = null): ChangeEvent => ({ topic, id })

function currentUser(db: Db): UserRow {
  const user = db.users.find((u) => u.id === session.get() && !u.removedAt)
  if (!user) throw new ApiError('unauthenticated', 'Sign in to continue.')
  return user
}
function owner(db: Db): UserRow {
  const user = currentUser(db)
  if (user.role !== 'owner') throw new ApiError('forbidden', 'Only the owner can do this.')
  return user
}

/** A signed-in read. */
async function query<T>(fn: (db: Db, user: UserRow) => T): Promise<T> {
  await network('read')
  return read((db) => {
    sweep(db)
    return fn(db, currentUser(db))
  })
}
/** A signed-in write. */
async function mutate<T>(fn: (db: Db, user: UserRow) => T, ...events: ChangeEvent[]): Promise<T> {
  await network('write')
  return write((db) => {
    sweep(db)
    return fn(db, currentUser(db))
  }, ...events)
}

const invalid = (fields: Record<string, string>) => new ApiError('invalid', Object.values(fields)[0] ?? 'Check the form.', fields)
const checkPassword = (password: string, name = 'password') => {
  if (password.length < 8) throw invalid({ [name]: 'Use at least 8 characters.' })
}
const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)

function requireInvite(db: Db, token: string): InviteRow {
  const invite = db.invites.find((i) => i.token === token)
  if (!invite || invite.status === 'revoked' || invite.status === 'accepted') throw new ApiError('not_found', 'This invite can’t be used.')
  if (invite.status === 'expired' || Date.parse(invite.expiresAt) < Date.now()) throw new ApiError('expired', 'This invite has expired.')
  return invite
}
const inviteUrl = (token: string) => `${location.origin}/invite/${token}`
const toInvite = ({ token: _token, ...invite }: InviteRow) => invite

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new ApiError('invalid', 'This file couldn’t be read.'))
    reader.readAsDataURL(file)
  })
}

const PREVIEW_MS = 10 * 60_000
/** The server gives an address on the private page host. Here it is an object URL. */
function previewUrl(html: string): string {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }))
  setTimeout(() => URL.revokeObjectURL(url), PREVIEW_MS)
  return url
}
function previewPage(db: Db, source: PreviewSource): string {
  if (source.kind === 'files') return renderPage(source.files, readTemplate(source.files['index.html']).sample)
  const revision = source.kind === 'project' ? db.revisions.find((r) => r.projectId === source.projectId && r.rev === source.rev) : null
  const version = db.templateVersions.find((v) => v.id === (source.kind === 'version' ? source.versionId : revision?.templateVersionId))
  if (!version) throw new ApiError('not_found', 'This page doesn’t exist.')
  return renderPage(version.files, revision?.content ?? (source.kind === 'version' ? source.content : undefined) ?? version.sample)
}

function requireReauth(db: Db): void {
  owner(db)
  if (db.reauthUntil < Date.now()) throw new ApiError('reauth_required', 'Confirm your password to continue.')
}
function setConnection(db: Db, next: Omit<AiConnection, 'name'>): AiConnection {
  const old = db.connections.find((c) => c.provider === next.provider)
  if (!old) throw new ApiError('not_found', 'This provider doesn’t exist.')
  return Object.assign(old, next)
}

const newSchema = (title: string): FormSchema => ({
  title,
  description: '',
  submitLabel: 'Send',
  thanksMessage: 'Thanks. Your answers have been sent.',
  fields: [{ id: uid('q'), type: 'short_text', label: 'Business name', help: '', required: true }],
})

/** Pins a template version, keeping any content that still fits. */
function pinVersion(db: Db, projectId: Id, versionId: Id | null): void {
  const row = getProject(db, projectId)
  row.templateVersionId = versionId
  row.draftRev += 1
  const version = versionFor(db, row)
  if (!version || !row.content) return
  row.content = adaptContent(version.manifest, version.sample, row.content)
  row.checks = checkPage(version.manifest, version.sample, row.content)
}

export const mockClient: ApiClient = {
  auth: {
    async me() {
      await network('read')
      return read((db) => {
        const user = db.users.find((u) => u.id === session.get() && !u.removedAt)
        return user ? toUser(user) : null
      })
    },
    async methods() {
      await network('read')
      return { google: true }
    },
    async checkSetupToken(token) {
      await network('read')
      return read((db) => {
        if (!db.setupTokens.includes(token)) throw new ApiError('expired', 'This setup link has expired or was already used.')
        return { workspaceName: db.workspace.name }
      })
    },
    async createOwner({ token, workspaceName, name, email, password }) {
      await network('write')
      if (!workspaceName.trim()) throw invalid({ workspaceName: 'Enter a workspace name.' })
      if (!name.trim()) throw invalid({ name: 'Enter your name.' })
      if (!isEmail(email.trim())) throw invalid({ email: 'Enter a full email address.' })
      checkPassword(password)
      const user = await write((db) => {
        if (!db.setupTokens.includes(token)) throw new ApiError('expired', 'This setup link has expired or was already used.')
        db.setupTokens = []
        db.workspace.name = workspaceName.trim()
        // The sample workspace already has an owner, and there is only one.
        for (const u of db.users) u.role = 'member'
        const row: UserRow = { id: uid('u'), name: name.trim(), email: email.trim().toLowerCase(), role: 'owner', joinedAt: nowIso(), lastActiveAt: nowIso(), hasPassword: true, password, removedAt: null }
        db.users.push(row)
        return toUser(row)
      }, ev('members'), ev('workspace'))
      session.set(user.id)
      return user
    },
    async signIn({ email, password }) {
      await network('write')
      const user = await read((db) => db.users.find((u) => u.email === email.trim().toLowerCase() && !u.removedAt && u.password && u.password === password))
      if (!user) throw new ApiError('invalid', 'That email and password don’t match.')
      session.set(user.id)
      return toUser(user)
    },
    async signInWithGoogle() {
      await network('write')
      const user = await read((db) => db.users.find((u) => u.role === 'owner'))
      if (!user) throw new ApiError('not_found', 'This Google account isn’t a member of the workspace.')
      session.set(user.id)
      return toUser(user)
    },
    async signOut() {
      await network('write')
      session.set(null)
    },
    async requestPasswordReset(email) {
      await network('write')
      await write((db) => {
        db.resets.push({ token: uid('reset'), email: email.trim().toLowerCase(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() })
      })
    },
    async checkResetToken(token) {
      await network('read')
      return read((db) => {
        const reset = db.resets.find((r) => r.token === token && Date.parse(r.expiresAt) > Date.now())
        if (!reset) throw new ApiError('expired', 'This reset link has expired or was already used.')
        return { email: reset.email }
      })
    },
    async resetPassword({ token, password }) {
      await network('write')
      checkPassword(password)
      const user = await write((db) => {
        const reset = db.resets.find((r) => r.token === token)
        const row = db.users.find((u) => u.email === reset?.email && !u.removedAt)
        if (!reset || !row) throw new ApiError('expired', 'This reset link has expired or was already used.')
        db.resets = db.resets.filter((r) => r !== reset)
        row.password = password
        row.hasPassword = true
        return toUser(row)
      })
      session.set(user.id)
      return user
    },
    async getInvite(token): Promise<InvitePreview> {
      await network('read')
      return read((db) => {
        const invite = requireInvite(db, token)
        return {
          email: invite.email,
          workspaceName: db.workspace.name,
          workspaceLogo: db.workspace.logo,
          invitedByName: db.users.find((u) => u.id === invite.invitedBy)?.name ?? 'The owner',
          expiresAt: invite.expiresAt,
        }
      })
    },
    async acceptInvite({ token, name, password }) {
      await network('write')
      if (!name.trim()) throw invalid({ name: 'Enter your name.' })
      checkPassword(password)
      const user = await write((db) => {
        const invite = requireInvite(db, token)
        invite.status = 'accepted'
        const row: UserRow = { id: uid('u'), name: name.trim(), email: invite.email, role: 'member', joinedAt: nowIso(), lastActiveAt: nowIso(), hasPassword: true, password, removedAt: null }
        db.users.push(row)
        return toUser(row)
      }, ev('members'))
      session.set(user.id)
      return user
    },
    updateProfile: ({ name }) =>
      mutate((_db, user) => {
        if (!name.trim()) throw invalid({ name: 'Enter your name.' })
        user.name = name.trim()
        return toUser(user)
      }, ev('session'), ev('members')),
    changePassword: ({ current, next }) =>
      mutate((_db, user) => {
        if (user.hasPassword && user.password !== current) throw invalid({ current: 'That isn’t your current password.' })
        checkPassword(next, 'next')
        user.password = next
        user.hasPassword = true
      }, ev('session')),
    reauthenticate: (password) =>
      mutate((db, user) => {
        if (user.password !== password) throw invalid({ password: 'That isn’t your password.' })
        db.reauthUntil = Date.now() + 10 * 60_000
      }),
  },

  members: {
    list: () => query((db) => db.users.filter((u) => !u.removedAt).map(toUser)),
    remove: (userId) =>
      mutate((db) => {
        const me = owner(db)
        const row = db.users.find((u) => u.id === userId)
        if (!row || row.id === me.id) throw new ApiError('invalid', 'The owner can’t be removed.')
        row.removedAt = nowIso()
      }, ev('members'), ev('session')),
    invites: () =>
      query((db) =>
        db.invites
          .filter((i) => i.status === 'pending' || i.status === 'expired')
          .map((i) => toInvite({ ...i, status: Date.parse(i.expiresAt) < Date.now() ? 'expired' : i.status })),
      ),
    invite: (input) =>
      mutate((db) => {
        const me = owner(db)
        const email = input.trim().toLowerCase()
        if (!isEmail(email)) throw invalid({ email: 'Enter a full email address.' })
        if (db.users.some((u) => u.email === email && !u.removedAt)) throw invalid({ email: 'This person is already a member.' })
        if (db.invites.some((i) => i.email === email && i.status === 'pending' && Date.parse(i.expiresAt) > Date.now()))
          throw invalid({ email: 'This person already has an invite.' })
        const row: InviteRow = { id: uid('inv'), email, invitedBy: me.id, createdAt: nowIso(), expiresAt: new Date(Date.now() + 7 * DAY).toISOString(), status: 'pending', token: uid('join') }
        db.invites.unshift(row)
        return { invite: toInvite(row), url: inviteUrl(row.token) }
      }, ev('members')),
    resendInvite: (inviteId) =>
      mutate((db) => {
        owner(db)
        const row = db.invites.find((i) => i.id === inviteId)
        if (!row) throw new ApiError('not_found', 'This invite doesn’t exist.')
        Object.assign(row, { status: 'pending', createdAt: nowIso(), expiresAt: new Date(Date.now() + 7 * DAY).toISOString(), token: uid('join') })
        return { invite: toInvite(row), url: inviteUrl(row.token) }
      }, ev('members')),
    revokeInvite: (inviteId) =>
      mutate((db) => {
        owner(db)
        const row = db.invites.find((i) => i.id === inviteId)
        if (row) row.status = 'revoked'
      }, ev('members')),
  },

  workspace: {
    get: () => query((db) => db.workspace),
    update: (patch) =>
      mutate((db) => {
        owner(db)
        if (patch.name !== undefined && !patch.name.trim()) throw invalid({ name: 'Enter a workspace name.' })
        Object.assign(db.workspace, patch)
        return db.workspace
      }, ev('workspace'), ev('ai')),
  },

  roadmap: mockRoadmap(
    () => query((db) => db.roadmap),
    (fn) =>
      mutate((db) => {
        owner(db)
        fn(db.roadmap)
        return db.roadmap
      }, ev('roadmap')),
  ),

  ai: {
    connections: () => query(connections),
    models: () => query((db, user) => models(db, user.id)),
    limits: () => query(limits),
    usage: () =>
      query((db) => {
        owner(db)
        // Runs from before the mock existed, so the table isn't empty on day one.
        const history: Record<Id, number> = { u_maya: 42, u_theo: 31, u_priya: 12 }
        return db.users
          .filter((u) => !u.removedAt)
          .map((u) => {
            const runs = db.runs.filter((r) => r.startedBy === u.id)
            const base = history[u.id] ?? 0
            return { userId: u.id, name: u.name, runs: base + runs.length, lastRunAt: runs.at(-1)?.startedAt ?? (base ? u.lastActiveAt : null) }
          })
          .sort((a, b) => b.runs - a.runs)
      }),
    startClaudeSignIn: () =>
      mutate((db) => {
        requireReauth(db)
        return { url: 'https://claude.ai/oauth/authorize?code=true' }
      }),
    completeClaudeSignIn: (code) =>
      mutate((db, user) => {
        requireReauth(db)
        if (code.trim().length < 6) throw invalid({ code: 'That code didn’t work. Copy the whole code and try again.' })
        return setConnection(db, { provider: 'claude', status: 'connected', account: user.email, plan: 'Claude Max', connectedAt: nowIso(), resetsAt: null })
      }, ev('ai')),
    saveClaudeToken: (token) =>
      mutate((db, user) => {
        requireReauth(db)
        if (!token.trim().startsWith('sk-ant-oat')) throw invalid({ token: 'This isn’t a setup token. It starts with sk-ant-oat.' })
        return setConnection(db, { provider: 'claude', status: 'connected', account: user.email, plan: 'Setup token', connectedAt: nowIso(), resetsAt: null })
      }, ev('ai')),
    startCodexSignIn: () =>
      mutate((db) => {
        requireReauth(db)
        return { verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'QK7D-M2XP', expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() }
      }),
    async waitForCodexSignIn(signal) {
      // Someone typing the code on another device.
      await pace(6000)
      if (signal?.aborted) throw new ApiError('expired', 'Sign-in was cancelled.')
      return write((db) => setConnection(db, { provider: 'codex', status: 'connected', account: currentUser(db).email, plan: 'ChatGPT Plus', connectedAt: nowIso(), resetsAt: null }), ev('ai'))
    },
    disconnect: (provider) =>
      mutate((db) => {
        requireReauth(db)
        setConnection(db, { provider, status: 'disconnected', account: null, plan: null, connectedAt: null, resetsAt: null })
      }, ev('ai')),
  },

  figma: {
    get: () => query((db, user) => db.figma?.[user.id] ?? { status: 'disconnected', account: null, connectedAt: null }),
    connect: () => query(() => ({ url: 'https://www.figma.com/' })),
    // There is no Figma to come back from, so any address works.
    complete: () =>
      mutate((db, user) => {
        const connection: FigmaConnection = { status: 'connected', account: user.email, connectedAt: nowIso() }
        db.figma = { ...db.figma, [user.id]: connection }
        return connection
      }, ev('figma')),
    cancel: () => query(() => undefined),
    disconnect: () => mutate((db, user) => void delete db.figma?.[user.id], ev('figma')),
  },

  forms: {
    list: () => query((db) => listForms(db)),
    get: (id) => query((db) => formDetail(db, getForm(db, id))),
    create: (input) =>
      mutate((db, user) => {
        const id = uid('form')
        db.forms.push({ id, publicId: id.slice(5, 15), status: 'draft', draft: newSchema(input?.title ?? 'Untitled form'), liveVersionId: null, rev: 1, updatedAt: nowIso(), createdBy: user.id, deletedAt: null, deletedBy: null })
        return formDetail(db, getForm(db, id))
      }, ev('forms')),
    saveDraft: ({ formId, rev, draft }) =>
      mutate((db) => {
        const row = getForm(db, formId)
        if (row.rev !== rev) throw new ApiError('conflict', 'Someone else edited this form. Reload to see their version.')
        Object.assign(row, { draft, rev: rev + 1, updatedAt: nowIso() })
        return formDetail(db, row)
      }, ev('forms', formId)),
    publish: (formId) =>
      mutate((db, user) => {
        const row = getForm(db, formId)
        const questions = row.draft.fields.filter((f) => f.type !== 'section')
        if (questions.length === 0) throw new ApiError('invalid', 'Add at least one question first.')
        if (row.draft.fields.some((f) => !f.label.trim())) throw new ApiError('invalid', 'Every question needs a title.')
        if (row.draft.fields.some((f) => f.options && f.options.filter((o) => o.trim()).length < 2)) throw new ApiError('invalid', 'Choice questions need at least two options.')
        const number = db.formVersions.filter((v) => v.formId === formId).length + 1
        const id = uid('fv')
        db.formVersions.push({ id, formId, number, schema: structuredClone(row.draft), createdAt: nowIso(), createdBy: user.id })
        Object.assign(row, { liveVersionId: id, status: 'open', updatedAt: nowIso() })
        return formDetail(db, row)
      }, ev('forms', formId)),
    setOpen: (formId, open) =>
      mutate((db) => {
        const row = getForm(db, formId)
        if (!row.liveVersionId) throw new ApiError('invalid', 'Open the form once before closing it.')
        row.status = open ? 'open' : 'closed'
        row.updatedAt = nowIso()
        return formDetail(db, row)
      }, ev('forms', formId)),
    duplicate: (formId) =>
      mutate((db, user) => {
        const source = getForm(db, formId)
        const id = uid('form')
        db.forms.push({ ...source, id, publicId: id.slice(5, 15), status: 'draft', liveVersionId: null, rev: 1, draft: { ...structuredClone(source.draft), title: `${source.draft.title} (copy)` }, updatedAt: nowIso(), createdBy: user.id })
        return formDetail(db, getForm(db, id))
      }, ev('forms')),
    remove: (id) => mutate((db, user) => moveToTrash(db, 'form', id, user.id), ev('forms', id), ev('trash')),
    submissions: (formId) =>
      query((db) => {
        getForm(db, formId)
        return listSubmissions(db, formId)
      }),
    submission: (id) =>
      query((db) => {
        const row = db.submissions.find((s) => s.id === id)
        if (!row) throw new ApiError('not_found', 'This response doesn’t exist.')
        return submissionView(db, row)
      }),
    purgeSubmission: (id) =>
      mutate((db) => {
        owner(db)
        db.submissions = db.submissions.filter((s) => s.id !== id)
        for (const p of db.projects) if (p.brief.submissionId === id) p.brief.submissionId = null
      }, ev('submissions', id), ev('forms')),
  },

  publicForms: {
    async get(publicId) {
      await network('read')
      return read((db) => {
        const row = db.forms.find((f) => f.publicId === publicId && !f.deletedAt)
        const version = db.formVersions.find((v) => v.id === row?.liveVersionId)
        if (!row || !version) throw new ApiError('not_found', 'This form isn’t available.')
        if (row.status === 'closed') throw new ApiError('expired', 'This form is closed.')
        return { publicId, versionId: version.id, schema: version.schema, workspaceName: db.workspace.name, workspaceLogo: db.workspace.logo }
      })
    },
    async upload(_publicId, file) {
      await network('write')
      if (file.size > MAX_UPLOAD) throw new ApiError('invalid', 'Files can be up to 5 MB.')
      if (!/^image\/(png|jpe?g|webp|gif)$|^application\/pdf$/.test(file.type)) throw new ApiError('invalid', 'Use a PNG, JPG, WebP, GIF or PDF file.')
      return { name: file.name, size: file.size, type: file.type, url: await readFile(file) }
    },
    async submit({ publicId, versionId, key, answers, trap }) {
      await network('write')
      // Filled only by bots. They get the same response as everyone else.
      if (trap) return
      await write((db) => {
        // This one already arrived, but its sender didn't hear so.
        if (db.submissions.some((s) => s.requestKey === key && db.forms.find((f) => f.id === s.formId)?.publicId === publicId)) return
        const row = db.forms.find((f) => f.publicId === publicId && !f.deletedAt)
        const version = db.formVersions.find((v) => v.id === versionId && v.formId === row?.id)
        if (!row || !version) throw new ApiError('not_found', 'This form isn’t available.')
        if (row.status !== 'open') throw new ApiError('expired', 'This form was closed while you were answering.')
        const fields: Record<string, string> = {}
        for (const f of version.schema.fields) {
          const value = answers[f.id]
          const empty = value === undefined || value === null || (typeof value === 'string' ? !value.trim() : value.length === 0)
          if (f.type === 'section') continue
          if (f.required && empty) fields[f.id] = 'Please answer this question.'
          else if (!empty && typeof value === 'string') {
            if (f.type === 'email' && !isEmail(value)) fields[f.id] = 'Enter a full email address.'
            if (f.type === 'url' && !/^https?:\/\/\S+\.\S+/.test(value)) fields[f.id] = 'Enter a full link that starts with https://.'
          }
        }
        if (Object.keys(fields).length) throw invalid(fields)
        db.submissions.push({ id: uid('sub'), formId: row.id, formVersionId: version.id, answers, createdAt: nowIso(), requestKey: key })
      }, ev('submissions'), ev('forms'))
    },
  },

  templates: {
    list: () => query((db) => listTemplates(db)),
    get: (id) => query((db) => templateDetail(db, getTemplate(db, id))),
    version: (id) =>
      query((db) => {
        const row = db.templateVersions.find((v) => v.id === id)
        if (!row) throw new ApiError('not_found', 'This template version doesn’t exist.')
        return row
      }),
    create: ({ name, description, category, files }) =>
      mutate((db, user) => {
        if (!name.trim()) throw invalid({ name: 'Enter a name.' })
        const id = uid('tpl')
        db.templates.push({ id, name: name.trim(), description, category, draft: { files: files ?? blankTemplate, updatedAt: nowIso(), updatedBy: user.id }, draftRev: 1, updatedAt: nowIso(), createdBy: user.id, deletedAt: null, deletedBy: null })
        return templateDetail(db, getTemplate(db, id))
      }, ev('templates')),
    updateDetails: (id, patch) =>
      mutate((db) => {
        if (patch.name !== undefined && !patch.name.trim()) throw invalid({ name: 'Enter a name.' })
        const row = getTemplate(db, id)
        Object.assign(row, patch, { updatedAt: nowIso() })
        return templateDetail(db, row)
      }, ev('templates', id)),
    async validate(files) {
      await network('read')
      return validateTemplate(files)
    },
    saveDraft: ({ templateId: id, rev, files }) =>
      mutate((db, user) => {
        const row = getTemplate(db, id)
        if (row.draftRev !== rev) throw new ApiError('conflict', 'Someone else changed this template while you were editing.')
        row.draftRev += 1
        row.draft = { files, updatedAt: nowIso(), updatedBy: user.id }
        row.updatedAt = nowIso()
        return templateDetail(db, row)
      }, ev('templates', id)),
    discardDraft: (id) =>
      mutate((db) => {
        const row = getTemplate(db, id)
        row.draft = null
        row.draftRev += 1
        return templateDetail(db, row)
      }, ev('templates', id)),
    publishVersion: (id, notes) =>
      mutate((db, user) => {
        const row = getTemplate(db, id)
        if (!row.draft) throw new ApiError('invalid', 'There are no changes to publish.')
        const error = validateTemplate(row.draft.files).find((i) => i.severity === 'error')
        if (error) throw new ApiError('invalid', error.message)
        const number = Math.max(0, ...db.templateVersions.filter((v) => v.templateId === id && !v.projectId).map((v) => v.number)) + 1
        db.templateVersions.push({ id: uid('tv'), templateId: id, number, notes: notes.trim(), files: row.draft.files, ...readTemplate(row.draft.files['index.html']), createdAt: nowIso(), createdBy: user.id, projectId: null })
        row.draft = null
        row.draftRev += 1
        row.updatedAt = nowIso()
        return templateDetail(db, row)
      }, ev('templates', id)),
    duplicate: (id) =>
      mutate((db, user) => {
        const source = templateDetail(db, getTemplate(db, id))
        const files: TemplateFiles = source.draft?.files ?? source.latest?.files ?? blankTemplate
        const copy = uid('tpl')
        db.templates.push({ id: copy, name: `${source.name} (copy)`, description: source.description, category: source.category, draft: { files, updatedAt: nowIso(), updatedBy: user.id }, draftRev: 1, updatedAt: nowIso(), createdBy: user.id, deletedAt: null, deletedBy: null })
        return templateDetail(db, getTemplate(db, copy))
      }, ev('templates')),
    remove: (id) => mutate((db, user) => moveToTrash(db, 'template', id, user.id), ev('templates', id), ev('trash')),
    createProjectVersion: ({ projectId, baseVersionId, files }) =>
      mutate((db, user) => {
        const project = getProject(db, projectId)
        const base = versionFor(db, project)
        if (!base) throw new ApiError('invalid', 'Choose a template first.')
        if (project.status === 'building') throw new ApiError('conflict', 'Wait for the build to finish.')
        if (base.id !== baseVersionId) throw new ApiError('conflict', 'Someone else changed this project’s template while you were editing.')
        const error = validateTemplate(files).find((i) => i.severity === 'error')
        if (error) throw new ApiError('invalid', error.message)
        const version = { id: uid('tv'), templateId: base.templateId, number: base.number, notes: `Only for ${project.name}`, files, ...readTemplate(files['index.html']), createdAt: nowIso(), createdBy: user.id, projectId }
        db.templateVersions.push(version)
        pinVersion(db, projectId, version.id)
        if (project.content) writeContent(db, project, { content: project.content, summary: 'Changed the template for this project', kind: 'template', author: { type: 'user', userId: user.id } })
        project.updatedAt = nowIso()
        return version
      }, ev('projects', projectId), ev('templates')),
  },

  projects: {
    list: () => query((db) => listProjects(db)),
    get: (id) => query((db) => projectDetail(db, getProject(db, id))),
    create: ({ prompt }) =>
      mutate((db, user) => {
        const id = uid('prj')
        db.projects.push({
          id,
          name: 'Untitled project',
          status: 'draft',
          step: 'brief',
          brief: { prompt: prompt.trim() || db.workspace.defaultPrompt, formId: null, submissionId: null, answers: [] },
          templateVersionId: null,
          content: null,
          rev: 0,
          draftRev: 0,
          checks: [],
          buildThreadId: null,
          createdAt: nowIso(),
          updatedAt: nowIso(),
          updatedBy: user.id,
          deletedAt: null,
          deletedBy: null,
        })
        return projectDetail(db, getProject(db, id))
      }, ev('projects')),
    updateDraft: ({ projectId: id, rev, patch }) =>
      mutate((db, user) => {
        const row = getProject(db, id)
        if (row.status !== 'draft') throw new ApiError('conflict', 'This project has already been built.')
        if (row.draftRev !== rev) throw new ApiError('conflict', 'Someone else changed this project while you were editing.')
        row.draftRev += 1
        if (patch.name !== undefined) row.name = patch.name.trim() || 'Untitled project'
        if (patch.step) row.step = patch.step
        if (patch.prompt !== undefined) row.brief.prompt = patch.prompt
        // A response belongs to its form.
        if (patch.formId !== undefined && patch.formId !== row.brief.formId) Object.assign(row.brief, { formId: patch.formId, ...(row.brief.submissionId && { submissionId: null, answers: [] }) })
        if (patch.submissionId !== undefined && patch.submissionId !== row.brief.submissionId) {
          const submission = db.submissions.find((s) => s.id === patch.submissionId)
          const previous = db.submissions.find((s) => s.id === row.brief.submissionId)
          const autoNamed = row.name === 'Untitled project' || (previous && submissionView(db, previous).label === row.name)
          row.brief.submissionId = submission?.id ?? null
          if (submission) {
            const view = submissionView(db, submission)
            row.brief.formId = submission.formId
            row.brief.answers = answersToBrief(view.schema, view.answers)
            if (autoNamed) row.name = view.label
          } else row.brief.answers = []
        }
        if (patch.answers) row.brief.answers = patch.answers
        if (patch.templateVersionId !== undefined) row.templateVersionId = patch.templateVersionId
        row.updatedAt = nowIso()
        row.updatedBy = user.id
        return projectDetail(db, row)
      }, ev('projects', id)),
    async confirmBuild(id) {
      const { detail, run } = await mutate((db, user) => {
        const row = getProject(db, id)
        if (row.status !== 'draft') return { detail: projectDetail(db, row), run: null }
        if (!row.templateVersionId) throw new ApiError('invalid', 'Choose a template first.')
        if (!row.brief.prompt.trim()) throw invalid({ prompt: 'Describe what you want to build.' })
        const modelId = buildModel(db, user.id)
        assertAiAvailable(db, user.id, modelId)
        const threadId = uid('th')
        db.threads.push({ id: threadId, kind: 'build', title: row.name, projectId: id, ownerId: user.id, updatedAt: nowIso() })
        addUserMessage(db, threadId, user.id, row.brief.prompt, [])
        Object.assign(row, { status: 'building', buildThreadId: threadId, updatedAt: nowIso(), updatedBy: user.id })
        const queued = queueRun(db, threadId, user.id, { modelId }, 'build')
        return { detail: projectDetail(db, row), run: queued }
      }, ev('projects', id))
      if (run) startBuild(run, id)
      return detail
    },
    rename: (id, name) =>
      mutate((db) => {
        if (!name.trim()) throw invalid({ name: 'Enter a name.' })
        const row = getProject(db, id)
        row.name = name.trim()
        return projectDetail(db, row)
      }, ev('projects', id)),
    duplicate: (id) =>
      mutate((db, user) => {
        const source = getProject(db, id)
        const copy = uid('prj')
        const threadId = source.buildThreadId ? uid('th') : null
        db.projects.push({ ...structuredClone(source), id: copy, name: `${source.name} (copy)`, status: source.status === 'building' ? 'needs_attention' : source.status, buildThreadId: threadId, rev: source.rev ? 1 : 0, createdAt: nowIso(), updatedAt: nowIso(), updatedBy: user.id })
        if (threadId) db.threads.push({ id: threadId, kind: 'build', title: source.name, projectId: copy, ownerId: user.id, updatedAt: nowIso() })
        if (source.content && source.templateVersionId)
          db.revisions.push({ rev: 1, projectId: copy, content: structuredClone(source.content), templateVersionId: source.templateVersionId, summary: `Copied from ${source.name}`, kind: 'copy', author: { type: 'user', userId: user.id }, createdAt: nowIso(), published: false })
        return projectDetail(db, getProject(db, copy))
      }, ev('projects')),
    remove: (id) => mutate((db, user) => moveToTrash(db, 'project', id, user.id), ev('projects', id), ev('publishing', id), ev('trash')),
    updateContent: ({ projectId, rev, content, summary }) =>
      mutate((db, user) => {
        const row = getProject(db, projectId)
        if (row.status === 'building') throw new ApiError('conflict', 'Wait for the build to finish.')
        if (row.rev !== rev) throw new ApiError('conflict', 'The page changed while you were editing. Your text is still here, so check it and save again.')
        writeContent(db, row, { content, summary, kind: 'edit', author: { type: 'user', userId: user.id } })
        return projectDetail(db, row)
      }, ev('projects', projectId)),
    revisions: (id) =>
      query((db) => {
        getProject(db, id)
        return db.revisions.filter((r) => r.projectId === id).sort((a, b) => b.rev - a.rev)
      }),
    restoreRevision: (id, rev) =>
      mutate((db, user) => {
        const row = getProject(db, id)
        const revision = db.revisions.find((r) => r.projectId === id && r.rev === rev)
        if (!revision) throw new ApiError('not_found', 'This version doesn’t exist.')
        if (row.status === 'building') throw new ApiError('conflict', 'Wait for the build to finish.')
        row.templateVersionId = revision.templateVersionId
        writeContent(db, row, { content: structuredClone(revision.content), summary: `Restored “${revision.summary}”`, kind: 'restore', author: { type: 'user', userId: user.id } })
        return projectDetail(db, row)
      }, ev('projects', id)),
  },

  publishing: {
    get: (id) =>
      query((db) => {
        getProject(db, id)
        return linkView(db, id)
      }),
    suggestSlug: (id) => query((db) => db.pageLinks.find((l) => l.projectId === id)?.slug ?? suggestSlug(db, getProject(db, id))),
    checkSlug: (id, slug) =>
      query((db) => {
        const reason = slugProblem(db, id, slug)
        return { ok: reason === null, reason }
      }),
    publish: (id, input) =>
      mutate((db, user) => {
        publish(db, id, input, user.id)
        return linkView(db, id)!
      }, ev('publishing', id), ev('projects', id)),
    updateLink: (id, patch) =>
      mutate((db) => {
        applyLink(db, id, patch)
        return linkView(db, id)!
      }, ev('publishing', id), ev('projects', id)),
    unpublish: (id) =>
      mutate((db) => {
        unpublish(db, id)
        return linkView(db, id)!
      }, ev('publishing', id), ev('projects', id)),
    rollback: (id, publicationId) =>
      mutate((db) => {
        if (!db.publications.some((p) => p.id === publicationId && p.projectId === id)) throw new ApiError('not_found', 'This version doesn’t exist.')
        for (const p of db.publications) if (p.projectId === id) p.live = p.id === publicationId
        return linkView(db, id)!
      }, ev('publishing', id), ev('projects', id)),
    createShareLink: (id, input) => mutate((db, user) => addShareLink(db, id, input, user.id), ev('publishing', id)),
    revokeShareLink: (id, shareLinkId) =>
      mutate((db) => {
        const link = db.pageLinks.find((l) => l.projectId === id)?.shareLinks.find((s) => s.id === shareLinkId)
        if (link) link.revokedAt = nowIso()
      }, ev('publishing', id)),
  },

  previews: {
    create: (source) => query((db) => ({ url: previewUrl(previewPage(db, source)), expiresAt: new Date(Date.now() + PREVIEW_MS).toISOString() })),
  },

  threads: {
    list: () =>
      query((db, user) =>
        db.threads
          .filter((t) => t.kind === 'chat' && t.ownerId === user.id)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .map((t) => threadSummary(db, t)),
      ),
    get: async (id) => {
      const stored = await query((db, user) => threadDetail(db, getThread(db, id, user)))
      return liveThread(id) ?? stored
    },
    watch: watchThread,
    async create({ text, refs, ...choice }) {
      const { detail, run } = await mutate((db, user) => {
        assertAiAvailable(db, user.id, choice.modelId)
        const id = uid('th')
        const title = text.replace(/\s+/g, ' ').trim()
        db.threads.push({ id, kind: 'chat', title: title.length > 48 ? `${title.slice(0, 47).trimEnd()}…` : title, projectId: null, ownerId: user.id, updatedAt: nowIso() })
        addUserMessage(db, id, user.id, text, refs)
        const queued = queueRun(db, id, user.id, choice, 'chat')
        return { detail: threadDetail(db, getThread(db, id, user)), run: queued }
      }, ev('threads'))
      startChat(run, text, refs)
      return detail
    },
    async send(threadId, { text, refs, fix = false, ...choice }) {
      const { detail, run, projectId } = await mutate((db, user) => {
        assertAiAvailable(db, user.id, choice.modelId)
        const thread = getThread(db, threadId, user)
        const queued = queueRun(db, threadId, user.id, choice, !thread.projectId ? 'chat' : fix ? 'fix' : 'change')
        addUserMessage(db, threadId, user.id, text, refs)
        return { detail: threadDetail(db, thread), run: queued, projectId: thread.projectId }
      }, ev('threads', threadId))
      if (projectId) startRefine(run, projectId, text)
      else startChat(run, text, refs)
      return detail
    },
    rename: (id, title) => mutate((db, user) => void (getThread(db, id, user).title = title.trim() || 'Untitled chat'), ev('threads', id)),
    remove: (id) =>
      mutate((db, user) => {
        getThread(db, id, user)
        db.threads = db.threads.filter((t) => t.id !== id)
        db.messages = db.messages.filter((m) => m.threadId !== id)
        db.runs = db.runs.filter((r) => r.threadId !== id)
      }, ev('threads', id)),
    stop: stopRun,
    async continueRun(runId, choice) {
      const next = await mutate((db, user) => {
        const old = db.runs.find((r) => r.id === runId)
        const thread = old && getThread(db, old.threadId, user)
        if (!old || !thread) throw new ApiError('not_found', 'This reply doesn’t exist.')
        const using = choice ?? { modelId: old.modelId, ...(old.effort && { effort: old.effort }), fast: old.fast }
        assertAiAvailable(db, user.id, using.modelId)
        const run = queueRun(db, thread.id, user.id, using, old.kind)
        const last = db.messages.filter((m) => m.threadId === thread.id && m.role === 'user').at(-1)
        const text = last?.parts.map((p) => (p.type === 'text' ? p.text : '')).join('') ?? ''
        const project = db.projects.find((p) => p.id === thread.projectId)
        if (project && run.kind === 'build') project.status = 'building'
        return { run, projectId: thread.projectId, text, refs: last?.refs ?? [] }
      }, ev('threads'), ev('projects'))
      if (next.projectId && next.run.kind === 'build') startBuild(next.run, next.projectId)
      else if (next.projectId) startRefine(next.run, next.projectId, next.text)
      else startChat(next.run, next.text, next.refs)
    },
    async decide(confirmationId, approve) {
      await network('write')
      const user = await read(currentUser)
      await decide(confirmationId, approve, user.id)
    },
  },

  media: {
    async upload(file) {
      await network('write')
      await read(currentUser)
      if (file.size > MAX_UPLOAD) throw new ApiError('invalid', 'Images can be up to 5 MB.')
      if (!/^image\/(png|jpe?g|webp|gif|avif)$/.test(file.type)) throw new ApiError('invalid', 'Use a PNG, JPG, WebP, GIF or AVIF image.')
      return { url: await readFile(file) }
    },
  },

  search: {
    query: (text) =>
      query((db) => {
        const q = text.trim().toLowerCase()
        const all = [
          ...listProjects(db).map((p) => ({ kind: 'project' as const, id: p.id, label: p.name, hint: p.templateName ?? 'Draft' })),
          ...listForms(db).map((f) => ({ kind: 'form' as const, id: f.id, label: f.title, hint: `${f.responseCount} responses` })),
          ...listTemplates(db).map((t) => ({ kind: 'template' as const, id: t.id, label: t.name, hint: t.category })),
          ...listForms(db).flatMap((f) => listSubmissions(db, f.id).map((s) => ({ kind: 'submission' as const, id: s.id, label: s.label, hint: f.title }))),
        ]
        return all.filter((r) => !q || r.label.toLowerCase().includes(q)).slice(0, 24)
      }),
  },

  trash: {
    list: () =>
      query((db) => {
        const row = (kind: 'project' | 'form' | 'template', r: { id: Id; deletedAt: string | null; deletedBy: Id | null }, label: string) =>
          r.deletedAt && r.deletedBy ? [{ kind, id: r.id, label, deletedAt: r.deletedAt, deletedBy: r.deletedBy, purgesAt: new Date(Date.parse(r.deletedAt) + TRASH_DAYS * DAY).toISOString() }] : []
        return [
          ...db.projects.flatMap((p) => row('project', p, p.name)),
          ...db.forms.flatMap((f) => row('form', f, f.draft.title)),
          ...db.templates.flatMap((t) => row('template', t, t.name)),
        ].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
      }),
    restore: (kind, id) =>
      mutate((db) => {
        const row = [...(kind === 'project' ? db.projects : kind === 'form' ? db.forms : db.templates)].find((r) => r.id === id)
        if (!row) throw new ApiError('not_found', 'This item is already gone.')
        Object.assign(row, { deletedAt: null, deletedBy: null })
        if (kind === 'project') settleStatus(getProject(db, id))
      }, ev('trash'), ev('projects'), ev('forms'), ev('templates')),
    purge: (kind, id) =>
      mutate((db) => {
        owner(db)
        if (kind === 'project') {
          db.projects = db.projects.filter((p) => p.id !== id)
          db.revisions = db.revisions.filter((r) => r.projectId !== id)
          db.publications = db.publications.filter((p) => p.projectId !== id)
          db.pageLinks = db.pageLinks.filter((l) => l.projectId !== id)
        } else if (kind === 'form') {
          db.forms = db.forms.filter((f) => f.id !== id)
          db.submissions = db.submissions.filter((s) => s.formId !== id)
        } else db.templates = db.templates.filter((t) => t.id !== id)
      }, ev('trash')),
  },

  subscribe: onChange,
}
