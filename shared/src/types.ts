/**
 * Domain types shared by the web app, the server and the mock API.
 * Dates are ISO strings. Ids are opaque strings.
 */

export type Id = string
export type IsoDate = string

// ── People ────────────────────────────────────────────────────────────────

export type Role = 'owner' | 'member'

export interface User {
  id: Id
  name: string
  email: string
  role: Role
  joinedAt: IsoDate
  lastActiveAt: IsoDate | null
  hasPassword: boolean
}

/** Which ways of signing in this deployment offers besides email and password. */
export interface AuthMethods {
  google: boolean
}

export interface Invite {
  id: Id
  email: string
  invitedBy: Id
  createdAt: IsoDate
  expiresAt: IsoDate
  status: 'pending' | 'expired' | 'accepted' | 'revoked'
}

/** What an unauthenticated visitor may learn from an invite link. */
export interface InvitePreview {
  email: string
  workspaceName: string
  workspaceLogo: string | null
  invitedByName: string
  expiresAt: IsoDate
}

export interface Workspace {
  name: string
  /** `/media/<name>` of an uploaded image. Anyone may load it while it is the logo. */
  logo: string | null
  defaultPrompt: string
  membersCanUseAi: boolean
  shareLinkDays: number
  /** Where published pages live. Set by the deployment. */
  readonly pageHosts: Record<Visibility, string>
}

// ── Roadmap ───────────────────────────────────────────────────────────────

/** In the order work moves through them. */
export const ROADMAP_STATUSES = ['not_started', 'design_preview', 'in_progress', 'in_review', 'complete'] as const
export type RoadmapStatus = (typeof ROADMAP_STATUSES)[number]

export interface RoadmapStep {
  id: Id
  title: string
  done: boolean
}
export interface RoadmapItem {
  id: Id
  title: string
  description: string
  status: RoadmapStatus
  /** A day such as `2027-01-31`, without a time zone. Null until it is confirmed. */
  plannedDate: string | null
  steps: RoadmapStep[]
}
export interface RoadmapPhase {
  id: Id
  title: string
  items: RoadmapItem[]
}
export interface RoadmapItemInput extends Pick<RoadmapItem, 'title' | 'description' | 'status' | 'plannedDate'> {
  phaseId: Id
  /** All steps in order. One with a known id keeps whether it is done; null adds a new one. */
  steps: { id: Id | null; title: string }[]
}

// ── Forms ─────────────────────────────────────────────────────────────────

export type FieldType =
  | 'short_text'
  | 'long_text'
  | 'email'
  | 'url'
  | 'phone'
  | 'number'
  | 'date'
  | 'choice'
  | 'checkboxes'
  | 'dropdown'
  | 'file'
  | 'section'

export interface FormField {
  id: Id
  type: FieldType
  label: string
  help: string
  required: boolean
  /** choice, checkboxes and dropdown only */
  options?: string[]
  placeholder?: string
}

export interface FormSchema {
  title: string
  description: string
  fields: FormField[]
  submitLabel: string
  thanksMessage: string
}

/** draft: never opened. open: accepting responses. closed: link shows a closed message. */
export type FormStatus = 'draft' | 'open' | 'closed'

export interface FormVersion {
  id: Id
  formId: Id
  number: number
  schema: FormSchema
  createdAt: IsoDate
  createdBy: Id
}

export interface FormSummary {
  id: Id
  publicId: string
  title: string
  status: FormStatus
  questionCount: number
  responseCount: number
  lastResponseAt: IsoDate | null
  updatedAt: IsoDate
  createdBy: Id
}

export interface FormDetail extends FormSummary {
  /** Autosaved working copy. Visitors only ever see `live`. */
  draft: FormSchema
  live: FormVersion | null
  /** True when `draft` differs from `live`. */
  hasUnpublishedChanges: boolean
  rev: number
}

export interface FileAnswer {
  name: string
  size: number
  type: string
  url: string
}

export type AnswerValue = string | string[] | FileAnswer[] | null
export type Answers = Record<Id, AnswerValue>

export interface Submission {
  id: Id
  formId: Id
  formVersionId: Id
  /** Schema the client actually answered, so old responses always read correctly. */
  schema: FormSchema
  answers: Answers
  /** Best human label, e.g. the business name. */
  label: string
  createdAt: IsoDate
  usedByProjectIds: Id[]
}
/** In lists. One answer can be 20,000 characters, so they are read one response at a time. */
export type SubmissionSummary = Omit<Submission, 'schema' | 'answers'>

export interface PublicForm {
  publicId: string
  versionId: Id
  schema: FormSchema
  workspaceName: string
  workspaceLogo: string | null
}

// ── Templates ─────────────────────────────────────────────────────────────

export interface TemplateFiles {
  'index.html': string
  'styles.css': string
  'script.js': string
}
export type TemplateFileName = keyof TemplateFiles

export type SlotType = 'text' | 'rich' | 'image' | 'link' | 'list'

export interface SlotDef {
  key: string
  type: SlotType
  label: string
  section: string | null
  /** Other sections that show the same value. Null is outside every section. */
  alsoIn?: (string | null)[]
  required: boolean
  /** text and rich: characters */
  maxLength?: number
  /** list only */
  minItems?: number
  maxItems?: number
  fields?: SlotDef[]
}

export interface SectionDef {
  key: string
  label: string
  optional: boolean
}

export interface StyleVariable {
  name: string
  label: string
  type: 'color' | 'choice'
  /** Allowed values. Anything else is rejected. */
  options: string[]
  default: string
}

export interface SlotManifest {
  sections: SectionDef[]
  slots: SlotDef[]
  variables: StyleVariable[]
}

export interface ImageValue {
  src: string
  alt: string
}
export interface LinkValue {
  href: string
}
export type ScalarSlotValue = string | ImageValue | LinkValue
export type ListItemValue = Record<string, ScalarSlotValue>
export type SlotValue = ScalarSlotValue | ListItemValue[]

/** Everything that can vary between two pages built from one template version. */
export interface PageContent {
  slots: Record<string, SlotValue>
  hiddenSections: string[]
  variables: Record<string, string>
}

export interface TemplateIssue {
  severity: 'error' | 'warning'
  message: string
  file: TemplateFileName
  line?: number
}

export interface TemplateVersion {
  id: Id
  templateId: Id
  number: number
  notes: string
  files: TemplateFiles
  manifest: SlotManifest
  /** The template's own sample copy. */
  sample: PageContent
  createdAt: IsoDate
  createdBy: Id
  /** Set when this version exists for one project only. */
  projectId: Id | null
}
/** In lists. The files can be megabytes. */
export type TemplateVersionSummary = Omit<TemplateVersion, 'files' | 'manifest' | 'sample'>

export interface TemplateSummary {
  id: Id
  name: string
  description: string
  category: string
  updatedAt: IsoDate
  createdBy: Id
  latest: TemplateVersionSummary | null
  projectCount: number
  hasDraft: boolean
}

export interface TemplateDraft {
  files: TemplateFiles
  updatedAt: IsoDate
  updatedBy: Id
}

export interface TemplateDetail extends TemplateSummary {
  latest: TemplateVersion | null
  /** Newest first, with `latest`. */
  versions: TemplateVersionSummary[]
  draft: TemplateDraft | null
  /** Goes up whenever the draft is saved, discarded or published. */
  draftRev: number
}

// ── Projects ──────────────────────────────────────────────────────────────

export type ProjectStatus = 'draft' | 'building' | 'ready' | 'needs_attention'
export type SetupStep = 'brief' | 'template' | 'review'

export interface BriefAnswer {
  id: Id
  label: string
  value: string
}

/** An editable copy. Editing it never changes the client's submission. */
export interface ProjectBrief {
  prompt: string
  formId: Id | null
  submissionId: Id | null
  answers: BriefAnswer[]
}

export interface PageCheck {
  id: Id
  severity: 'error' | 'warning'
  message: string
  slot: string | null
}

export interface ProjectSummary {
  id: Id
  name: string
  status: ProjectStatus
  step: SetupStep
  clientName: string | null
  templateName: string | null
  updatedAt: IsoDate
  updatedBy: Id
  publication: { state: 'public' | 'private'; slug: string; hasChanges: boolean } | null
  /** What to show on the card, or null before the first build. */
  thumbnail: { rev: number } | null
}

export interface ProjectDetail extends Omit<ProjectSummary, 'thumbnail'> {
  brief: ProjectBrief
  templateVersion: TemplateVersion | null
  content: PageContent | null
  rev: number
  /** Goes up whenever the setup draft is saved. */
  draftRev: number
  checks: PageCheck[]
  buildThreadId: Id | null
  createdAt: IsoDate
}

export interface ProjectDraftPatch {
  name?: string
  step?: SetupStep
  prompt?: string
  submissionId?: Id | null
  formId?: Id | null
  answers?: BriefAnswer[]
  templateVersionId?: Id | null
}

export interface ProjectRevision {
  rev: number
  projectId: Id
  content: PageContent
  templateVersionId: Id
  summary: string
  /** `build` is part of the first version, `request` was asked of the AI, `edit` was typed by hand. */
  kind: 'build' | 'request' | 'edit' | 'restore' | 'copy' | 'template'
  author: { type: 'user'; userId: Id } | { type: 'ai'; runId: Id; userId: Id }
  createdAt: IsoDate
  published: boolean
}

// ── Publishing ────────────────────────────────────────────────────────────

export type Visibility = 'public' | 'private'

export interface Publication {
  id: Id
  projectId: Id
  rev: number
  createdAt: IsoDate
  createdBy: Id
  live: boolean
}

export interface ShareLink {
  id: Id
  label: string
  createdAt: IsoDate
  createdBy: Id
  expiresAt: IsoDate
  revokedAt: IsoDate | null
  /** Only present in the response that creates it. */
  url?: string
}

export interface PageLink {
  projectId: Id
  slug: string
  visibility: Visibility
  noindex: boolean
  live: Publication | null
  publications: Publication[]
  shareLinks: ShareLink[]
  /** Address people see, e.g. preview.example.com/landing-page-1 */
  displayUrl: string
  /** Address that opens the page. */
  url: string
  hasChanges: boolean
}

export interface PublishInput {
  slug: string
  visibility: Visibility
  noindex: boolean
}

// ── Previews ──────────────────────────────────────────────────────────────

/** A page to show in a frame. Template code only ever runs on the private page host, never in the app. */
export type PreviewSource =
  /** A saved revision of a project. */
  | { kind: 'project'; projectId: Id; rev: number }
  /** A template version with its sample copy, or with content that isn't saved yet. */
  | { kind: 'version'; versionId: Id; content?: PageContent }
  /** A template that isn't published, with its own sample copy. */
  | { kind: 'files'; files: TemplateFiles }

/** A signed address that works for a few minutes. An open page keeps working after that. */
export interface PreviewLink {
  url: string
  expiresAt: IsoDate
}

// ── Threads, messages, runs ───────────────────────────────────────────────

export type AssetKind = 'project' | 'form' | 'template' | 'submission'

export interface AssetRef {
  kind: AssetKind
  id: Id
  label: string
}

/** Which ones exist is up to the server. */
export type ProviderId = string

export interface ModelOption {
  id: string
  provider: ProviderId
  label: string
  description: string
  available: boolean
  /** The one to start with when nobody has chosen. */
  isDefault: boolean
  /** How hard it can think, least first, in the provider's words. Empty when that can't be chosen. */
  efforts: string[]
  defaultEffort: string | null
  /** Offers quicker replies that use more of the plan. */
  fastMode: boolean
  /** Older or rarely used. Listed under “More models”. */
  more: boolean
  /** Another id it had before. Older conversations and browsers still use it. */
  alias?: string
}
/** How a reply is made. What a model doesn't offer falls back to its default. */
export interface ModelChoice {
  modelId: string
  effort?: string
  fast?: boolean
}

export type ToolStatus = 'running' | 'done' | 'error'

export interface TextPart {
  type: 'text'
  text: string
}
export interface ToolPart {
  type: 'tool'
  id: Id
  label: string
  detail: string
  status: ToolStatus
  target: AssetRef | null
  /** A secret address for the member, such as a new share link. It is never stored, so it is gone after a few minutes. */
  once?: string
}
export interface RevisionPart {
  type: 'revision'
  rev: number
  changed: string[]
}
export interface ConfirmationPart {
  type: 'confirmation'
  id: Id
  kind: 'write' | 'destructive' | 'publish'
  title: string
  confirmLabel: string
  target: AssetRef
  /** Everything that would happen, in full. `before` is the text that `value` replaces. */
  details: { label: string; value: string; before?: string }[]
  status: 'pending' | 'approved' | 'declined' | 'expired'
  expiresAt: IsoDate
  decidedBy: Id | null
}
export type MessagePart = TextPart | ToolPart | RevisionPart | ConfirmationPart

export interface Message {
  id: Id
  threadId: Id
  role: 'user' | 'assistant'
  authorId: Id | null
  refs: AssetRef[]
  parts: MessagePart[]
  createdAt: IsoDate
  runId: Id | null
}

export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'done'
  | 'stopped'
  | 'interrupted'
  | 'failed'

export interface RunProgress {
  /** 0 to 1 */
  value: number
  label: string
  /** Page section being written, so the preview can follow. */
  section: string | null
}

export interface Run {
  id: Id
  threadId: Id
  /** `fix` works through the page's open checks instead of reading the message. */
  kind: 'build' | 'change' | 'fix' | 'chat'
  status: RunStatus
  modelId: string
  startedBy: Id
  startedAt: IsoDate
  finishedAt: IsoDate | null
  progress: RunProgress | null
  error: { code: ApiErrorCode; message: string } | null
  effort: string | null
  fast: boolean
  /** Null until the provider has reported something. */
  usage: RunUsage | null
}
/** Only what the provider reported. Nothing here is estimated. */
export interface RunUsage {
  /** Everything the model read, including `cachedTokens`. */
  inputTokens: number
  /** Null when a reply didn't say, which isn't the same as none. */
  cachedTokens: number | null
  outputTokens: number
  /** How full the conversation was at the last request. `max` is null when the provider didn't say. */
  context: { used: number; max: number | null } | null
}

export interface ThreadSummary {
  id: Id
  kind: 'build' | 'chat'
  title: string
  updatedAt: IsoDate
  activeRun: Run | null
}

export interface ThreadDetail extends ThreadSummary {
  projectId: Id | null
  messages: Message[]
  /** Most recent run, active or finished. */
  lastRun: Run | null
  usage: ThreadUsage
}
/** All replies of a conversation together. */
export interface ThreadUsage extends Pick<RunUsage, 'inputTokens' | 'cachedTokens' | 'outputTokens'> {
  /** Replies the sums include. */
  reported: number
  /** Finished replies the provider gave no numbers for. */
  unreported: number
}

// ── AI connections ────────────────────────────────────────────────────────

export interface AiConnection {
  provider: ProviderId
  name: string
  status: 'disconnected' | 'connected' | 'expired' | 'limited'
  account: string | null
  plan: string | null
  connectedAt: IsoDate | null
  /** Set when status is `limited`. */
  resetsAt: IsoDate | null
}

export interface ClaudeSignIn {
  url: string
}
export interface CodexSignIn {
  verificationUrl: string
  userCode: string
  expiresAt: IsoDate
}

/** One allowance of a subscription, as the provider reports it. */
export interface LimitWindow {
  id: string
  label: string
  /** 0 to 100. */
  usedPercent: number
  resetsAt: IsoDate | null
  /** Nothing works once it is used up. Others are for one model or for extra spending. */
  planWide: boolean
}
export interface AiLimits {
  provider: ProviderId
  windows: LimitWindow[]
  /** When `windows` was read. Null before the first time. */
  checkedAt: IsoDate | null
  /** Why there is nothing newer: the account has no such limits, or they couldn't be read. */
  problem: 'unsupported' | 'failed' | null
}

/** A member's own Figma account. Nobody else can use it. */
export interface FigmaConnection {
  status: 'disconnected' | 'connected' | 'expired'
  account: string | null
  connectedAt: IsoDate | null
}

export interface AiUsageRow {
  userId: Id
  name: string
  runs: number
  lastRunAt: IsoDate | null
}

// ── Trash and search ──────────────────────────────────────────────────────

export interface TrashItem {
  kind: 'project' | 'form' | 'template'
  id: Id
  label: string
  deletedAt: IsoDate
  deletedBy: Id
  purgesAt: IsoDate
}

export interface SearchResult extends AssetRef {
  hint: string
}

// ── Errors and events ─────────────────────────────────────────────────────

export type ApiErrorCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'conflict'
  | 'expired'
  | 'reauth_required'
  | 'ai_unavailable'
  | 'ai_limit'
  | 'rate_limited'
  | 'network'

export class ApiError extends Error {
  readonly code: ApiErrorCode
  /** Field name → message, for `invalid`. */
  readonly fields: Record<string, string>
  constructor(code: ApiErrorCode, message: string, fields: Record<string, string> = {}) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.fields = fields
  }
}

/** Topics that changed. The UI refetches what it shows; it never patches from events. */
export type Topic =
  | 'session'
  | 'members'
  | 'workspace'
  | 'roadmap'
  | 'ai'
  | 'figma'
  | 'forms'
  | 'submissions'
  | 'templates'
  | 'projects'
  | 'publishing'
  | 'threads'
  | 'trash'

export interface ChangeEvent {
  topic: Topic
  id: Id | null
}
