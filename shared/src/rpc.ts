import { z } from 'zod'
import type { ApiClient } from './api'
import type { AiConnection } from './types'

/**
 * The HTTP contract: `POST /api/rpc/<group.method>` with the arguments as a JSON array.
 * The answer is the method's result as JSON (`null` for nothing), or
 * `{ error: { code, message, fields } }` with a matching status.
 *
 * This table is the only place that says who may call a method and what it accepts, so
 * an undeclared method can't be reached and the permission matrix can be tested as data.
 */
export type Access =
  /** No session needed. */
  | 'public'
  | 'member'
  | 'owner'
  /** Owner, with the password confirmed in the last few minutes. */
  | 'reauth'
/** Named rate limits. Their sizes are server configuration. */
export type Limit = 'auth' | 'submit' | 'ai' | 'heavy'

interface Def<A extends z.ZodTuple> {
  args: A
  access: Access
  limit?: Limit
}
const def = <A extends z.ZodTuple>(access: Access, args: A, limit?: Limit): Def<A> => ({ access, args, ...(limit ? { limit } : {}) })
const none = z.tuple([])
/** One positional argument list. */
const args = <T extends [z.ZodType, ...z.ZodType[]]>(...types: T) => z.tuple(types)

const id = z.string().regex(/^[\w-]{1,80}$/)
const token = z.string().regex(/^[\w-]{1,200}$/)
const line = (max: number) => z.string().max(max)
const rev = z.number().int().min(0)
const email = line(254)
const password = line(1024)

const formField = z.strictObject({
  id,
  type: z.enum(['short_text', 'long_text', 'email', 'url', 'phone', 'number', 'date', 'choice', 'checkboxes', 'dropdown', 'file', 'section']),
  label: line(500),
  help: line(2000),
  required: z.boolean(),
  options: z.array(line(300)).max(100).optional(),
  placeholder: line(300).optional(),
})
export const formSchema = z.strictObject({
  title: line(200),
  description: line(5000),
  fields: z.array(formField).max(100),
  submitLabel: line(60),
  thanksMessage: line(2000),
})

const fileAnswer = z.strictObject({ name: line(300), size: z.number().int().min(0), type: line(100), url: line(300) })
const answers = z.record(id, z.union([line(20_000), z.array(line(300)).max(100), z.array(fileAnswer).max(20), z.null()]))

export const MAX_TEMPLATE_FILE = 1_500_000
export const templateFiles = z.strictObject({
  'index.html': line(MAX_TEMPLATE_FILE),
  'styles.css': line(MAX_TEMPLATE_FILE),
  'script.js': line(MAX_TEMPLATE_FILE),
})

const scalarValue = z.union([
  line(20_000),
  z.strictObject({ src: line(2_000_000), alt: line(1000) }),
  z.strictObject({ href: line(2000) }),
])
const slotKey = z.string().min(1).max(120)
export const slotValue = z.union([scalarValue, z.array(z.record(slotKey, scalarValue)).max(200)])
export const pageContent = z.strictObject({
  slots: z.record(slotKey, slotValue),
  hiddenSections: z.array(slotKey).max(200),
  variables: z.record(slotKey, line(200)),
})

const provider = z.enum(['claude', 'codex'])
const publishInput = z.strictObject({ slug: line(80), visibility: z.enum(['public', 'private']), noindex: z.boolean() })
const ref = z.strictObject({ kind: z.enum(['project', 'form', 'template', 'submission']), id, label: line(300) })
const refs = z.array(ref).max(20)
const trashKind = z.enum(['project', 'form', 'template'])
const modelId = line(100)
const text = line(20_000)

export const rpc = {
  'auth.me': def('public', none),
  'auth.methods': def('public', none),
  'auth.checkSetupToken': def('public', args(token), 'auth'),
  'auth.createOwner': def('public', args(z.strictObject({ token, workspaceName: line(80), name: line(80), email, password })), 'auth'),
  'auth.signIn': def('public', args(z.strictObject({ email, password })), 'auth'),
  'auth.signOut': def('public', none),
  'auth.requestPasswordReset': def('public', args(email), 'auth'),
  'auth.checkResetToken': def('public', args(token), 'auth'),
  'auth.resetPassword': def('public', args(z.strictObject({ token, password })), 'auth'),
  'auth.getInvite': def('public', args(token), 'auth'),
  'auth.acceptInvite': def('public', args(z.strictObject({ token, name: line(80), password })), 'auth'),
  'auth.updateProfile': def('member', args(z.strictObject({ name: line(80) }))),
  'auth.changePassword': def('member', args(z.strictObject({ current: password, next: password })), 'auth'),
  'auth.reauthenticate': def('member', args(password), 'auth'),

  'members.list': def('member', none),
  'members.remove': def('owner', args(id)),
  'members.invites': def('member', none),
  'members.invite': def('owner', args(email)),
  'members.resendInvite': def('owner', args(id)),
  'members.revokeInvite': def('owner', args(id)),

  'workspace.get': def('member', none),
  'workspace.update': def('owner', args(z.strictObject({ name: line(80), defaultPrompt: line(5000), membersCanUseAi: z.boolean(), shareLinkDays: z.number().int().min(1).max(90) }).partial())),

  'ai.connections': def('member', none),
  'ai.models': def('member', none),
  'ai.usage': def('owner', none),
  'ai.startClaudeSignIn': def('reauth', none),
  'ai.completeClaudeSignIn': def('reauth', args(line(2000))),
  'ai.saveClaudeToken': def('reauth', args(line(2000))),
  'ai.startCodexSignIn': def('reauth', none),
  /** Waits up to 25 seconds, then answers null so the client asks again. */
  'ai.pollCodexSignIn': def('owner', none),
  'ai.cancelCodexSignIn': def('owner', none),
  'ai.disconnect': def('reauth', args(provider)),

  'forms.list': def('member', none),
  'forms.get': def('member', args(id)),
  'forms.create': def('member', args(z.strictObject({ title: line(200).optional() }).optional())),
  'forms.saveDraft': def('member', args(z.strictObject({ formId: id, rev, draft: formSchema }))),
  'forms.publish': def('member', args(id)),
  'forms.setOpen': def('member', args(id, z.boolean())),
  'forms.duplicate': def('member', args(id)),
  'forms.remove': def('member', args(id)),
  'forms.submissions': def('member', args(id)),
  'forms.submission': def('member', args(id)),
  'forms.purgeSubmission': def('owner', args(id)),

  'publicForms.get': def('public', args(id)),
  'publicForms.submit': def('public', args(z.strictObject({ publicId: id, versionId: id, answers, trap: line(1000) })), 'submit'),

  'templates.list': def('member', none),
  'templates.get': def('member', args(id)),
  'templates.version': def('member', args(id)),
  'templates.create': def('member', args(z.strictObject({ name: line(120), description: line(1000), category: line(60), files: templateFiles.optional() }))),
  'templates.updateDetails': def('member', args(id, z.strictObject({ name: line(120), description: line(1000), category: line(60) }).partial())),
  'templates.validate': def('member', args(templateFiles)),
  'templates.saveDraft': def('member', args(z.strictObject({ templateId: id, rev, files: templateFiles }))),
  'templates.discardDraft': def('member', args(id)),
  'templates.publishVersion': def('member', args(id, line(2000))),
  'templates.duplicate': def('member', args(id)),
  'templates.remove': def('member', args(id)),
  'templates.createProjectVersion': def('member', args(id, templateFiles)),

  'projects.list': def('member', none),
  'projects.get': def('member', args(id)),
  'projects.create': def('member', args(z.strictObject({ prompt: line(20_000) }))),
  'projects.updateDraft': def(
    'member',
    args(
      z.strictObject({
        projectId: id,
        rev,
        patch: z
          .strictObject({
            name: line(120),
            step: z.enum(['brief', 'template', 'review']),
            prompt: line(20_000),
            submissionId: id.nullable(),
            formId: id.nullable(),
            answers: z.array(z.strictObject({ id, label: line(500), value: line(20_000) })).max(200),
            templateVersionId: id.nullable(),
          })
          .partial(),
      }),
    ),
  ),
  'projects.confirmBuild': def('member', args(id), 'ai'),
  'projects.rename': def('member', args(id, line(120))),
  'projects.duplicate': def('member', args(id)),
  'projects.remove': def('member', args(id)),
  'projects.updateContent': def('member', args(z.strictObject({ projectId: id, rev, content: pageContent, summary: line(500) }))),
  'projects.revisions': def('member', args(id)),
  'projects.restoreRevision': def('member', args(id, rev)),

  'publishing.get': def('member', args(id)),
  'publishing.suggestSlug': def('member', args(id)),
  'publishing.checkSlug': def('member', args(id, line(200))),
  'publishing.publish': def('member', args(id, publishInput), 'heavy'),
  'publishing.updateLink': def('member', args(id, publishInput.partial())),
  'publishing.unpublish': def('member', args(id)),
  'publishing.rollback': def('member', args(id, id)),
  'publishing.createShareLink': def('member', args(id, z.strictObject({ label: line(60), days: z.number().int().min(1).max(90) }))),
  'publishing.revokeShareLink': def('member', args(id, id)),

  'previews.create': def(
    'member',
    args(
      z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('project'), projectId: id, rev }),
        z.strictObject({ kind: z.literal('version'), versionId: id, content: pageContent.optional() }),
        z.strictObject({ kind: z.literal('files'), files: templateFiles }),
      ]),
    ),
  ),

  'threads.list': def('member', none),
  'threads.get': def('member', args(id)),
  'threads.create': def('member', args(z.strictObject({ text, refs, modelId })), 'ai'),
  'threads.send': def('member', args(id, z.strictObject({ text, refs, modelId, fix: z.boolean().optional() })), 'ai'),
  'threads.rename': def('member', args(id, line(200))),
  'threads.remove': def('member', args(id)),
  'threads.stop': def('member', args(id)),
  'threads.continueRun': def('member', args(id), 'ai'),
  'threads.decide': def('member', args(id, z.boolean())),

  'search.query': def('member', args(line(200))),

  'trash.list': def('member', none),
  'trash.restore': def('member', args(trashKind, id)),
  'trash.purge': def('owner', args(trashKind, id)),
} satisfies Record<string, Def<z.ZodTuple>>

export type RpcMethod = keyof typeof rpc

/** Client methods that aren't a single JSON call. */
type Special = 'auth.signInWithGoogle' | 'ai.waitForCodexSignIn' | 'publicForms.upload' | 'media.upload' | 'threads.watch' | 'subscribe'
/** Calls the HTTP client makes on behalf of a special method. */
interface Extra {
  'ai.pollCodexSignIn': () => Promise<AiConnection | null>
  'ai.cancelCodexSignIn': () => Promise<void>
}
type Methods = {
  [G in keyof ApiClient as ApiClient[G] extends (...a: never[]) => unknown ? never : G]: keyof ApiClient[G] & string
}
type ClientMethod = { [G in keyof Methods]: `${G}.${Methods[G]}` }[keyof Methods]
type Signature<M extends string> = M extends keyof Extra
  ? Extra[M]
  : M extends `${infer G extends keyof Methods}.${infer N}`
    ? N extends keyof ApiClient[G]
      ? ApiClient[G][N]
      : never
    : never

export type RpcArgs<M extends RpcMethod> = Signature<M> extends (...a: infer A) => unknown ? A : never
export type RpcResult<M extends RpcMethod> = Signature<M> extends (...a: never[]) => Promise<infer R> ? R : never

/** Compile errors here mean the table and `ApiClient` have drifted apart. */
type Missing = Exclude<ClientMethod, RpcMethod | Special>
type Unknown = Exclude<RpcMethod, ClientMethod | keyof Extra>
type Accepts = { [M in RpcMethod]: RpcArgs<M> extends z.input<(typeof rpc)[M]['args']> ? never : M }[RpcMethod]
const complete: [Missing, Unknown, Accepts] extends [never, never, never] ? true : { missing: Missing; unknown: Unknown; wrongArguments: Accepts } = true
void complete

export const isRpcMethod = (name: string): name is RpcMethod => Object.hasOwn(rpc, name)
