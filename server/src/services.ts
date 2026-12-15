import type { AssetRef, Id, PageCheck, PageContent, ProjectDetail, ProjectRevision, TemplateFiles, TemplateVersion, ThreadDetail, TrashItem } from '@pageflow/shared'
import type { RpcArgs, RpcMethod, RpcResult } from '@pageflow/shared/rpc'
import { createAi } from './ai'
import type { AiProvider } from './ai/contract'
import { createAuth } from './auth'
import { Sessions } from './auth/sessions'
import { Users } from './auth/users'
import { Bus } from './bus'
import type { Config } from './config'
import type { Db } from './db'
import { createMailer } from './email'
import { createFigma, type Figma } from './figma'
import { createForms } from './forms'
import type { Actor, RequestContext } from './http/context'
import { RateLimiter } from './http/security'
import { createLibrary } from './library'
import type { Logger } from './log'
import { createMedia } from './media'
import { createMembers } from './members'
import { Audit } from './ops/audit'
import { Disk } from './ops/disk'
import { Lifecycle } from './ops/lifecycle'
import { createPreview } from './preview'
import { createProjects } from './projects'
import { createPublishing } from './publishing'
import { createRenderer } from './renderer'
import { createRoadmap } from './roadmap'
import { loadSigner, type Signer } from './sign'
import { createTemplates } from './templates'

/**
 * Every module and what it offers the others. The HTTP API and AI tools call the same
 * methods, so a rule is written once. A module may read any table but writes only its own.
 */

/** What exists before any module. Safe to use while a module is being created. */
export interface Core {
  config: Config
  log: Logger
  db: Db
  bus: Bus
  sessions: Sessions
  users: Users
  signer: Signer
  audit: Audit
  disk: Disk
  limiter: RateLimiter
  lifecycle: Lifecycle
  /** False after a crash. Queued runs then wait for a member instead of starting by themselves. */
  cleanStart: boolean
  /** Replaces the real AI. Only tests set it. */
  providers: AiProvider[] | null
}

type Group<M extends string> = M extends `${infer G}.${string}` ? G : never
type Caller<G extends string> = G extends 'auth' | 'publicForms' ? RequestContext : Actor
/** A group of `ApiClient` methods with the caller as the first argument. */
export type Api<G extends Group<RpcMethod>> = {
  [M in RpcMethod as M extends `${G}.${infer N}` ? N : never]: (caller: Caller<G>, ...args: RpcArgs<M>) => RpcResult<M> | Promise<RpcResult<M>>
}
export type RpcServices = { [G in Group<RpcMethod>]: Api<G> }

/** Something with a 30-day trash and a place in search. */
export interface Library {
  trashed: () => TrashItem[]
  restore: (actor: Actor, id: Id) => void
  /** Permanent. Also used for what has been in the trash too long, with a null actor. */
  purge: (actor: Actor | null, id: Id) => void
  /** Best matches first. Without text, the newest. */
  search: (text: string, limit: number) => (AssetRef & { hint: string })[]
}

export interface Mailer {
  send: (mail: { to: string; subject: string; text: string; html: string }) => Promise<void>
}

export interface MediaFile {
  /** `<sha256>.<ext>` */
  name: string
  /** `/media/<name>`, the address stored in content and answers. */
  url: string
  mime: string
  bytes: number
  width: number | null
  height: number | null
}
export interface Media {
  /** Checks what the bytes really are, re-encodes images and stores the file once. PDFs only with `pdf`. */
  save: (input: { data: Uint8Array; source: 'member' | 'form'; userId: Id | null; pdf: boolean }) => Promise<MediaFile>
  find: (name: string) => MediaFile | null
  read: (name: string) => Promise<Uint8Array>
}

export interface Templates extends Api<'templates'>, Library {
  findVersion: (versionId: Id) => TemplateVersion | null
  /** Adds the templates that ship with the app and retires those that no longer do. Does nothing for ones that were added before. */
  addSamples: (ownerId: Id) => number
}

export interface WriteContent {
  projectId: Id
  /** The revision this change was made on. Anything else is a conflict. */
  rev: number
  content: PageContent
  summary: string
  kind: ProjectRevision['kind']
  /** Set when the AI writes. Only a run may write while the project is building. */
  runId: Id | null
}
export interface Projects extends Api<'projects'>, Library {
  /** The only way page content changes: validates, renders, verifies and records a revision. */
  writeContent: (actor: Actor, input: WriteContent) => ProjectDetail
  /** A saved revision with the template it was made for. Throws `not_found`, also for deleted projects. */
  revision: (projectId: Id, rev: number) => { content: PageContent; version: TemplateVersion }
  /** Pins a version and keeps the content that still fits. Used for project-only versions and for replacing a template. */
  changeTemplate: (actor: Actor, input: { projectId: Id; versionId: Id; summary: string; runId: Id | null }) => ProjectDetail
  /** What Chromium found. Ignored when the page has changed since `rev`. */
  recordBrowserChecks: (projectId: Id, rev: number, checks: PageCheck[]) => void
  /** Called when a run in the project's thread ends. Decides between `ready` and `needs_attention`. */
  settle: (projectId: Id, outcome: 'finished' | 'interrupted' | 'failed' | 'stopped') => void
}

export interface Preview extends Api<'previews'> {
  /** Looks at the current revision in Chromium, unless that has been done. Resolves when the result is stored. Throws `network` when Chromium can't be reached. */
  ensureChecked: (projectId: Id) => Promise<void>
  /** Starts the same check without waiting. Safe to call after every write. */
  checkSoon: (projectId: Id) => void
  /** A PNG for the AI to look at. */
  screenshot: (page: { files: TemplateFiles; content: PageContent }, width: number) => Promise<Uint8Array>
}

export interface RenderInput {
  /** A complete document from `renderPage`, with media under `RENDER_MEDIA`. */
  html: string
  /** Every file the page may load, by the name after `RENDER_MEDIA`. Anything else is blocked. */
  media: { name: string; mime: string; data: Uint8Array }[]
  width: number
  screenshot: boolean
}
export interface RenderResult {
  /** Pixels the page is wider than the window. */
  overflow: number
  /** The section that causes the overflow, when one does. */
  overflowSection: string | null
  brokenImages: { src: string; section: string | null }[]
  scriptErrors: string[]
  height: number
  screenshot: Uint8Array | null
}
export interface Renderer {
  render: (input: RenderInput) => Promise<RenderResult>
  available: () => Promise<boolean>
}

export interface Threads extends Api<'threads'> {
  /** The same as `get`, but never async: a socket subscribes in the same step, so it misses nothing. */
  snapshot: (actor: Actor, threadId: Id) => ThreadDetail
  /**
   * Creates the project's thread. With a prompt it also posts it and queues the first build,
   * or throws `ai_unavailable` or `ai_limit`. Call it inside the transaction that changes the project.
   */
  openBuild: (actor: Actor, input: { projectId: Id; title: string; prompt: string | null }) => Id
  /** Stops active runs: everything a removed member started, or everything on a deleted project. */
  stopRuns: (of: { userId: Id } | { projectId: Id }) => void
}

export interface Services extends Core {
  auth: Api<'auth'> & {
    /** A new one-time link that creates the owner. Null once there is one. */
    setupLink: () => string | null
  }
  members: Api<'members'>
  workspace: Api<'workspace'>
  roadmap: Api<'roadmap'>
  mailer: Mailer
  figma: Figma
  forms: Api<'forms'> & Library
  publicForms: Api<'publicForms'>
  media: Media
  templates: Templates
  projects: Projects
  search: Api<'search'>
  trash: Api<'trash'>
  previews: Preview
  renderer: Renderer
  publishing: Api<'publishing'>
  ai: Api<'ai'>
  threads: Threads
}

export function createCore(o: { config: Config; log: Logger; db: Db; cleanStart?: boolean; providers?: AiProvider[] | null }): Core {
  const { config, log, db } = o
  db.onError = (err) => log.error('something after a commit failed', { err })
  return {
    config,
    log,
    db,
    bus: new Bus(db),
    sessions: new Sessions(db),
    users: new Users(db),
    signer: loadSigner(`${config.homeDir}/signing.key`),
    audit: new Audit(db),
    disk: new Disk(config.dataDir, config.diskMinFreeBytes),
    limiter: new RateLimiter(config.rateLimitScale),
    lifecycle: new Lifecycle(log),
    cleanStart: o.cleanStart ?? true,
    providers: o.providers ?? null,
  }
}

/**
 * Modules get the finished object and use each other only when they are called, so the
 * order here doesn't matter. `replace` swaps modules for fakes in tests.
 */
export function createServices(core: Core, replace: Partial<Services> = {}): Services {
  const s = { ...core } as Services
  Object.assign(
    s,
    { mailer: createMailer(s), renderer: createRenderer(s), media: createMedia(s) },
    { auth: createAuth(s), ...createMembers(s) },
    { figma: createFigma(s), roadmap: createRoadmap(s) },
    createForms(s),
    { templates: createTemplates(s), projects: createProjects(s), ...createLibrary(s) },
    { previews: createPreview(s), publishing: createPublishing(s) },
    createAi(s),
    replace,
  )
  return s
}
