import type {
  AiConnection,
  FigmaConnection,
  Answers,
  FormSchema,
  FormStatus,
  FormVersion,
  Id,
  Invite,
  Message,
  PageCheck,
  PageContent,
  ProjectBrief,
  ProjectRevision,
  ProjectStatus,
  Publication,
  RoadmapPhase,
  Run,
  SetupStep,
  ShareLink,
  TemplateDraft,
  TemplateVersion,
  User,
  Visibility,
  Workspace,
} from '@pageflow/shared'

/** Rows the mock keeps. They mirror the tables in ARCHITECTURE.md section 3. */
export interface Deletable {
  deletedAt: string | null
  deletedBy: Id | null
}
export interface UserRow extends User {
  password: string
  removedAt: string | null
}
export interface InviteRow extends Invite {
  token: string
}
export interface FormRow extends Deletable {
  id: Id
  publicId: string
  status: FormStatus
  draft: FormSchema
  liveVersionId: Id | null
  rev: number
  updatedAt: string
  createdBy: Id
}
export interface SubmissionRow {
  id: Id
  formId: Id
  formVersionId: Id
  answers: Answers
  createdAt: string
  /** Made up by the visitor's page. Sample responses have none. */
  requestKey?: string
}
export interface TemplateRow extends Deletable {
  id: Id
  name: string
  description: string
  category: string
  draft: TemplateDraft | null
  draftRev: number
  updatedAt: string
  createdBy: Id
}
export interface ProjectRow extends Deletable {
  id: Id
  name: string
  status: ProjectStatus
  step: SetupStep
  brief: ProjectBrief
  templateVersionId: Id | null
  content: PageContent | null
  rev: number
  draftRev: number
  checks: PageCheck[]
  buildThreadId: Id | null
  createdAt: string
  updatedAt: string
  updatedBy: Id
}
export interface ShareLinkRow extends ShareLink {
  token: string
}
export interface PageLinkRow {
  projectId: Id
  slug: string
  oldSlugs: string[]
  visibility: Visibility
  noindex: boolean
  shareLinks: ShareLinkRow[]
}
export interface ThreadRow {
  id: Id
  kind: 'build' | 'chat'
  title: string
  projectId: Id | null
  ownerId: Id
  updatedAt: string
}
export interface RunRow extends Run {
  /** Refreshed while the tab that owns the run is alive. */
  beatAt: number
}

export interface Db {
  schema: number
  users: UserRow[]
  invites: InviteRow[]
  setupTokens: string[]
  resets: { token: string; email: string; expiresAt: string }[]
  workspace: Workspace
  roadmap: RoadmapPhase[]
  connections: AiConnection[]
  /** By member. Missing until someone connects. */
  figma?: Record<Id, FigmaConnection>
  reauthUntil: number
  forms: FormRow[]
  formVersions: FormVersion[]
  submissions: SubmissionRow[]
  templates: TemplateRow[]
  templateVersions: TemplateVersion[]
  projects: ProjectRow[]
  revisions: ProjectRevision[]
  publications: Publication[]
  pageLinks: PageLinkRow[]
  threads: ThreadRow[]
  messages: Message[]
  runs: RunRow[]
}

/** Bump to discard stored mock data after a shape change. */
export const SCHEMA = 6
