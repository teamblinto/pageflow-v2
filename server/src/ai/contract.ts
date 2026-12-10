import type { AiConnection, AiLimits, AssetRef, ClaudeSignIn, CodexSignIn, ConfirmationPart, Id, MessagePart, ModelOption, ProviderId, Run, RunProgress, RunUsage } from '@pageflow/shared'
import type { z } from 'zod'
import type { Actor } from '../http/context'

/**
 * How the parts of the AI runtime fit together. The queue owns runs, confirmations and
 * messages. A provider runs one turn of a model. A profile says what a kind of thread
 * may do. None of them knows how the others work.
 */

// ── Tools ─────────────────────────────────────────────────────────────────

export type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: 'image/png' }

export interface ToolOutput {
  content: ToolContent[]
  /** One short line for the chat, such as “12 answers”. */
  detail?: string
  /** What the tool created or changed, so the chat can link to it. */
  target?: AssetRef
  /** A secret address for the member alone. It is shown under this step for a few minutes and never stored. Don't put it in `content` or `detail`. */
  once?: string
}

/** A refusal the model should read and can act on. `ApiError` from a service is shown to it the same way. */
export class ToolError extends Error {
  constructor(
    message: string,
    /** What the member reads, where the message has data in it that is marked for the model. */
    readonly shown = message,
  ) {
    super(message)
  }
}

/** What a tool may use. Permissions are those of `actor`, the member who started the run. */
export interface RunScope {
  readonly run: Pick<Run, 'id' | 'kind' | 'threadId'>
  readonly thread: { id: Id; kind: 'build' | 'chat'; projectId: Id | null; title: string }
  /** Read again for every tool call, so a removed member or a lost role takes effect at once. It has the run's `signal`, so a service can check once more before it writes. */
  readonly actor: Actor
  readonly signal: AbortSignal
  /** Whose model works on it. */
  readonly provider: ProviderId
  /** Remembers something this chat created, so later changes to it need no confirmation. */
  created: (ref: AssetRef) => void
  progress: (progress: RunProgress) => void
}

interface ToolBase<S extends z.ZodRawShape> {
  name: string
  description: string
  input: S
  /** For the chat, in the present: “Reading the brief”. */
  label: (args: z.infer<z.ZodObject<S>>) => string
  run: (args: z.infer<z.ZodObject<S>>, scope: RunScope) => ToolOutput | Promise<ToolOutput>
}
export interface ReadTool<S extends z.ZodRawShape = z.ZodRawShape> extends ToolBase<S> {
  effect: 'read'
}
/**
 * `write` asks a member unless the chat created or was given its target. `destructive` and
 * `publish` always ask. The approval covers exactly the arguments shown.
 */
export interface ChangeTool<S extends z.ZodRawShape = z.ZodRawShape> extends ToolBase<S> {
  effect: ConfirmationPart['kind']
  /** What the call changes. Null when it only creates something new. Throws when that doesn't exist. */
  target: (args: z.infer<z.ZodObject<S>>, scope: RunScope) => AssetRef | null
  confirm: (args: z.infer<z.ZodObject<S>>, scope: RunScope) => Pick<ConfirmationPart, 'title' | 'confirmLabel' | 'details'>
}
export type ToolDef<S extends z.ZodRawShape = z.ZodRawShape> = ReadTool<S> | ChangeTool<S>
// Tools with different inputs share a list. Arguments are parsed with the tool's own schema first.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDef<any>
/** Ties the argument type of the functions to `input`. */
export const defineTool = <S extends z.ZodRawShape>(tool: ToolDef<S>): AnyTool => tool

/** A tool ready for a provider: arguments checked, confirmation asked, errors turned into text. Never rejects. */
export interface BoundTool {
  name: string
  description: string
  shape: z.ZodRawShape
  jsonSchema: Record<string, unknown>
  readOnly: boolean
  call: (args: unknown) => Promise<{ content: ToolContent[]; isError: boolean }>
}

// ── Profiles ──────────────────────────────────────────────────────────────

export interface RunSetup {
  system: string
  /** What the model gets for this turn. Client text in it is marked as untrusted data. */
  prompt: string
  tools: AnyTool[]
  /** Lets the provider search the web. Opening pages is a tool of the profile. */
  webSearch: boolean
}
export interface RunProfile {
  setup: (scope: RunScope, input: { text: string; refs: AssetRef[]; history: string | null }) => RunSetup | Promise<RunSetup>
  /** The server's own check after the model says it is done. Text means: one more turn with this. Called once. */
  review?: (scope: RunScope) => Promise<string | null>
  /** Runs in the transaction that ends the run, whatever the outcome, also after a restart. Returns parts to add to the message. */
  settled?: (scope: Pick<RunScope, 'run' | 'thread'>, outcome: 'finished' | 'interrupted' | 'failed' | 'stopped') => MessagePart[]
  /** When `settled` threw and was undone: only what must not stay as it was. */
  unsettled?: (scope: Pick<RunScope, 'run' | 'thread'>) => void
}
export type RunProfiles = Record<'build' | 'chat', RunProfile>

// ── Providers ─────────────────────────────────────────────────────────────

export type TurnEvent =
  | { type: 'session'; sessionId: string }
  /** `messageId` is the provider's id of one answer. A new one starts a new paragraph. */
  | { type: 'text'; messageId: string; text: string }
  /** Something the provider does itself, such as a web search. Our own tools are reported by the queue. */
  | { type: 'activity'; id: string; label: string; detail: string; done: boolean }
  /** What this turn has used so far, as the provider counts it. */
  | { type: 'usage'; usage: TurnUsage }

/** `model_limit`: only this model is used up, the others of the plan go on. */
export type TurnErrorCode = 'limit' | 'model_limit' | 'signed_out' | 'wrong_billing' | 'crashed' | 'timeout' | 'max_turns' | 'resume_failed' | 'provider'
/** What the provider didn't report is missing. */
export type TurnUsage = Partial<Omit<RunUsage, 'cachedTokens'>> & { cachedTokens?: number; turns?: number }
export type TurnOutcome = { usage?: TurnUsage } & (
  | { status: 'done' }
  | { status: 'interrupted' }
  | { status: 'failed'; error: { code: TurnErrorCode; message: string; resetsAt?: string } }
)
export interface TurnInput {
  prompt: string
  system: string
  tools: readonly BoundTool[]
  webSearch: boolean
  model: string
  effort: string | null
  fast: boolean
  maxTurns: number
  /** An empty directory of the thread's own. */
  cwd: string
  resumeSessionId: string | null
  onEvent: (event: TurnEvent) => void
}
export interface ProviderTurn {
  /** Asks the model to stop. */
  interrupt: () => Promise<void>
  /** Ends the process. `done` still settles. */
  kill: () => void
  /** Settles exactly once and never rejects. */
  readonly done: Promise<TurnOutcome>
}

export type KnownModel = Omit<ModelOption, 'available'> & {
  /** What the provider calls its fast mode. */
  fastTier?: string
}
/** One subscription and the CLI that uses it. */
export interface AiProvider {
  readonly id: ProviderId
  readonly name: string
  /** The last known ones, whatever the connection is. Changes are announced with `bus.change('ai')`. */
  models: () => KnownModel[]
  limits: () => AiLimits
  /** Reads models and limits again when they are older than this. Never rejects. */
  discover: (maxAgeMs: number) => Promise<void>
  /** The last known state. Changes are announced with `bus.change('ai')`. */
  connection: () => AiConnection
  /** Asks the CLI. Called at start and after a sign-in problem. */
  refresh: () => Promise<AiConnection>
  startTurn: (input: TurnInput) => ProviderTurn
  signOut: () => Promise<void>
  /** Claude: a link, then a code that the owner pastes, or a long-lived token. */
  claude?: {
    start: () => Promise<ClaudeSignIn>
    complete: (code: string) => Promise<AiConnection>
    saveToken: (token: string) => Promise<AiConnection>
  }
  /** Codex: a code the owner types on OpenAI's page. `poll` waits up to `ms` and answers null when nothing happened. */
  codex?: {
    start: () => Promise<CodexSignIn>
    poll: (ms: number) => Promise<AiConnection | null>
    cancel: () => void
  }
  stop: () => Promise<void>
}
