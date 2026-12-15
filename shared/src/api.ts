import type {
  AiConnection,
  AiLimits,
  AiUsageRow,
  Answers,
  AssetRef,
  AuthMethods,
  ChangeEvent,
  ClaudeSignIn,
  CodexSignIn,
  FigmaConnection,
  FileAnswer,
  FormDetail,
  FormSchema,
  FormSummary,
  Id,
  Invite,
  InvitePreview,
  ModelChoice,
  ModelOption,
  PageContent,
  PageLink,
  PreviewLink,
  PreviewSource,
  ProjectDetail,
  ProjectDraftPatch,
  ProjectRevision,
  ProjectSummary,
  ProviderId,
  PublicForm,
  PublishInput,
  RoadmapItemInput,
  RoadmapPhase,
  SearchResult,
  ShareLink,
  Submission,
  SubmissionSummary,
  TemplateDetail,
  TemplateFiles,
  TemplateIssue,
  TemplateSummary,
  TemplateVersion,
  ThreadDetail,
  ThreadSummary,
  TrashItem,
  User,
  Workspace,
} from './types'

/**
 * The only door between UI and data. The HTTP client and the test mock both
 * implement it. Every method rejects with `ApiError`.
 */
export interface ApiClient {
  auth: {
    /** Null when signed out. */
    me: () => Promise<User | null>
    methods: () => Promise<AuthMethods>
    /** The one-time link printed by setup. Rejects `expired` when it was used, replaced or is too old. */
    checkSetupToken: (token: string) => Promise<{ workspaceName: string }>
    createOwner: (input: { token: string; workspaceName: string; name: string; email: string; password: string }) => Promise<User>
    signIn: (input: { email: string; password: string }) => Promise<User>
    /** Leaves the app for Google and comes back to `next`, or joins with an invite. Resolves only where no redirect is needed. */
    signInWithGoogle: (input?: { next?: string; invite?: string }) => Promise<User>
    signOut: () => Promise<void>
    /** Resolves whether or not the address exists. */
    requestPasswordReset: (email: string) => Promise<void>
    /** Rejects `expired` when the link can't be used. */
    checkResetToken: (token: string) => Promise<{ email: string }>
    resetPassword: (input: { token: string; password: string }) => Promise<User>
    getInvite: (token: string) => Promise<InvitePreview>
    acceptInvite: (input: { token: string; name: string; password: string }) => Promise<User>
    updateProfile: (input: { name: string }) => Promise<User>
    changePassword: (input: { current: string; next: string }) => Promise<void>
    /** Opens a short window in which AI sign-in and sign-out are allowed. */
    reauthenticate: (password: string) => Promise<void>
  }
  members: {
    list: () => Promise<User[]>
    remove: (userId: Id) => Promise<void>
    invites: () => Promise<Invite[]>
    /** `url` is returned once so it can be copied. */
    invite: (email: string) => Promise<{ invite: Invite; url: string }>
    resendInvite: (inviteId: Id) => Promise<{ invite: Invite; url: string }>
    revokeInvite: (inviteId: Id) => Promise<void>
  }
  workspace: {
    get: () => Promise<Workspace>
    update: (patch: Partial<Omit<Workspace, 'pageHosts'>>) => Promise<Workspace>
  }
  /** What is planned for Pageflow. Everyone reads it; only the owner changes it. Every change returns the new roadmap. */
  roadmap: {
    get: () => Promise<RoadmapPhase[]>
    addPhase: (title: string) => Promise<RoadmapPhase[]>
    renamePhase: (id: Id, title: string) => Promise<RoadmapPhase[]>
    /** `to` is the new place, counted from 0. */
    movePhase: (id: Id, to: number) => Promise<RoadmapPhase[]>
    /** Permanent, with everything in it. */
    removePhase: (id: Id) => Promise<RoadmapPhase[]>
    addItem: (input: RoadmapItemInput) => Promise<RoadmapPhase[]>
    /** An item that changes phase goes to the end of the new one. */
    updateItem: (id: Id, patch: Partial<RoadmapItemInput>) => Promise<RoadmapPhase[]>
    /** Within its phase. */
    moveItem: (id: Id, to: number) => Promise<RoadmapPhase[]>
    /** Permanent. */
    removeItem: (id: Id) => Promise<RoadmapPhase[]>
    setStepDone: (id: Id, done: boolean) => Promise<RoadmapPhase[]>
  }
  ai: {
    connections: () => Promise<AiConnection[]>
    /** What the connected accounts offer. `refresh` asks them again first. */
    models: (refresh?: boolean) => Promise<ModelOption[]>
    /** How much of each subscription is used. Read at most every few minutes unless `refresh` is set. */
    limits: (refresh?: boolean) => Promise<AiLimits[]>
    usage: () => Promise<AiUsageRow[]>
    startClaudeSignIn: () => Promise<ClaudeSignIn>
    completeClaudeSignIn: (code: string) => Promise<AiConnection>
    saveClaudeToken: (token: string) => Promise<AiConnection>
    startCodexSignIn: () => Promise<CodexSignIn>
    /** Resolves once the device code is approved. */
    waitForCodexSignIn: (signal?: AbortSignal) => Promise<AiConnection>
    disconnect: (provider: ProviderId) => Promise<void>
  }
  figma: {
    get: () => Promise<FigmaConnection>
    /** Figma's sign-in page, for a new tab. Good for 5 minutes. On the server's own computer that is all: the connection changes by itself. */
    connect: () => Promise<{ url: string }>
    /** Anywhere else, Figma sends the browser to an address on `localhost` that can't open. The member pastes it here. */
    complete: (address: string) => Promise<FigmaConnection>
    /** Ends a sign-in that isn't finished. */
    cancel: () => Promise<void>
    disconnect: () => Promise<void>
  }
  forms: {
    list: () => Promise<FormSummary[]>
    get: (formId: Id) => Promise<FormDetail>
    create: (input?: { title?: string }) => Promise<FormDetail>
    /** Autosave. Rejects `conflict` when `rev` is stale. */
    saveDraft: (input: { formId: Id; rev: number; draft: FormSchema }) => Promise<FormDetail>
    /** Freezes the draft as a new version and opens the form. */
    publish: (formId: Id) => Promise<FormDetail>
    setOpen: (formId: Id, open: boolean) => Promise<FormDetail>
    duplicate: (formId: Id) => Promise<FormDetail>
    remove: (formId: Id) => Promise<void>
    submissions: (formId: Id) => Promise<SubmissionSummary[]>
    submission: (submissionId: Id) => Promise<Submission>
    /** Permanent. Owner only. */
    purgeSubmission: (submissionId: Id) => Promise<void>
  }
  publicForms: {
    /** Rejects `not_found`, or `expired` when the form is closed. */
    get: (publicId: string) => Promise<PublicForm>
    upload: (publicId: string, file: File) => Promise<FileAnswer>
    /**
     * `trap` comes from a hidden field that only bots fill in. `key` is made up by the page: sending
     * the same one again, after an answer got lost, doesn't add a second response.
     */
    submit: (input: { publicId: string; versionId: Id; key: string; answers: Answers; trap: string }) => Promise<void>
  }
  templates: {
    list: () => Promise<TemplateSummary[]>
    get: (templateId: Id) => Promise<TemplateDetail>
    version: (versionId: Id) => Promise<TemplateVersion>
    create: (input: { name: string; description: string; category: string; files?: TemplateFiles }) => Promise<TemplateDetail>
    updateDetails: (templateId: Id, patch: { name?: string; description?: string; category?: string }) => Promise<TemplateDetail>
    validate: (files: TemplateFiles) => Promise<TemplateIssue[]>
    /** Autosave. Rejects `conflict` when `rev` isn't the current `draftRev`. */
    saveDraft: (input: { templateId: Id; rev: number; files: TemplateFiles }) => Promise<TemplateDetail>
    discardDraft: (templateId: Id) => Promise<TemplateDetail>
    /** Rejects `invalid` when the draft has errors. */
    publishVersion: (templateId: Id, notes: string) => Promise<TemplateDetail>
    duplicate: (templateId: Id) => Promise<TemplateDetail>
    remove: (templateId: Id) => Promise<void>
    /** Creates a version only this project can use, and pins the project to it. `baseVersionId` is the one that was edited. */
    createProjectVersion: (input: { projectId: Id; baseVersionId: Id; files: TemplateFiles }) => Promise<TemplateVersion>
  }
  projects: {
    list: () => Promise<ProjectSummary[]>
    get: (projectId: Id) => Promise<ProjectDetail>
    create: (input: { prompt: string }) => Promise<ProjectDetail>
    /** Autosave of the setup steps. Rejects `conflict` when `rev` isn't the current `draftRev`. */
    updateDraft: (input: { projectId: Id; rev: number; patch: ProjectDraftPatch }) => Promise<ProjectDetail>
    /** Idempotent: freezes the brief, pins the template and queues the build. */
    confirmBuild: (projectId: Id) => Promise<ProjectDetail>
    rename: (projectId: Id, name: string) => Promise<ProjectDetail>
    duplicate: (projectId: Id) => Promise<ProjectDetail>
    remove: (projectId: Id) => Promise<void>
    /** Rejects `conflict` when `rev` is stale and `invalid` when a slot rule is broken. */
    updateContent: (input: { projectId: Id; rev: number; content: PageContent; summary: string }) => Promise<ProjectDetail>
    revisions: (projectId: Id) => Promise<ProjectRevision[]>
    restoreRevision: (projectId: Id, rev: number) => Promise<ProjectDetail>
  }
  publishing: {
    /** Null until the project is first published. */
    get: (projectId: Id) => Promise<PageLink | null>
    suggestSlug: (projectId: Id) => Promise<string>
    checkSlug: (projectId: Id, slug: string) => Promise<{ ok: boolean; reason: string | null }>
    /** First publish, or publish the latest changes. */
    publish: (projectId: Id, input: PublishInput) => Promise<PageLink>
    updateLink: (projectId: Id, patch: Partial<PublishInput>) => Promise<PageLink>
    unpublish: (projectId: Id) => Promise<PageLink>
    rollback: (projectId: Id, publicationId: Id) => Promise<PageLink>
    createShareLink: (projectId: Id, input: { label: string; days: number }) => Promise<ShareLink>
    revokeShareLink: (projectId: Id, shareLinkId: Id) => Promise<void>
  }
  previews: {
    create: (source: PreviewSource) => Promise<PreviewLink>
  }
  threads: {
    /** General chats of the signed-in member. */
    list: () => Promise<ThreadSummary[]>
    get: (threadId: Id) => Promise<ThreadDetail>
    /** Live snapshots while a run streams. Returns an unsubscribe function. */
    watch: (threadId: Id, listener: (thread: ThreadDetail) => void) => () => void
    /** Creates the chat and sends its first message. */
    create: (input: ModelChoice & { text: string; refs: AssetRef[] }) => Promise<ThreadDetail>
    /** In a project, `fix` asks the AI to work through the open checks. */
    send: (threadId: Id, input: ModelChoice & { text: string; refs: AssetRef[]; fix?: boolean }) => Promise<ThreadDetail>
    rename: (threadId: Id, title: string) => Promise<void>
    remove: (threadId: Id) => Promise<void>
    stop: (runId: Id) => Promise<void>
    /** Resumes an interrupted or failed run, with its own model unless `choice` names another. */
    continueRun: (runId: Id, choice?: ModelChoice) => Promise<void>
    decide: (confirmationId: Id, approve: boolean) => Promise<void>
  }
  media: {
    upload: (file: File) => Promise<{ url: string }>
  }
  search: {
    query: (text: string) => Promise<SearchResult[]>
  }
  trash: {
    list: () => Promise<TrashItem[]>
    restore: (kind: TrashItem['kind'], id: Id) => Promise<void>
    /** Permanent. Owner only. */
    purge: (kind: TrashItem['kind'], id: Id) => Promise<void>
  }
  /** Returns an unsubscribe function. */
  subscribe: (listener: (event: ChangeEvent) => void) => () => void
}
