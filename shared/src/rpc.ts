import { z } from 'zod'
import type { ApiClient } from './api'
import { MAX } from './limits'
import { ROADMAP_STATUSES, type AiConnection } from './types'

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
const email = line(MAX.email)
const password = line(MAX.password)

const formField = z.strictObject({
  id,
  type: z.enum(['short_text', 'long_text', 'email', 'url', 'phone', 'number', 'date', 'choice', 'checkboxes', 'dropdown', 'file', 'section']),
  label: line(MAX.questionLabel),
  help: line(MAX.questionHelp),
  required: z.boolean(),
  options: z.array(line(MAX.option)).max(MAX.options).optional(),
  placeholder: line(MAX.placeholder).optional(),
})
export const formSchema = z.strictObject({
  title: line(MAX.formTitle),
  description: line(MAX.formDescription),
  fields: z.array(formField).max(MAX.questions),
  submitLabel: line(MAX.submitLabel),
  thanksMessage: line(MAX.thanksMessage),
})

const fileAnswer = z.strictObject({ name: line(300), size: z.number().int().min(0), type: line(100), url: line(300) })
const answers = z.record(id, z.union([line(MAX.answer), z.array(line(MAX.option)).max(MAX.options), z.array(fileAnswer).max(20), z.null()]))

export const templateFiles = z.strictObject({
  'index.html': line(MAX.templateFile),
  'styles.css': line(MAX.templateFile),
  'script.js': line(MAX.templateFile),
})

const scalarValue = z.union([
  line(20_000),
  z.strictObject({ src: line(2_000_000), alt: line(MAX.altText) }),
  z.strictObject({ href: line(MAX.linkAddress) }),
])
const slotKey = z.string().min(1).max(120)
export const slotValue = z.union([scalarValue, z.array(z.record(slotKey, scalarValue)).max(200)])
export const pageContent = z.strictObject({
  slots: z.record(slotKey, slotValue),
  hiddenSections: z.array(slotKey).max(200),
  variables: z.record(slotKey, line(200)),
})

const publishInput = z.strictObject({ slug: line(MAX.slug), visibility: z.enum(['public', 'private']), noindex: z.boolean() })
const ref = z.strictObject({ kind: z.enum(['project', 'form', 'template', 'submission']), id, label: line(300) })
const refs = z.array(ref).max(20)
const trashKind = z.enum(['project', 'form', 'template'])
const choice = { modelId: line(100), effort: line(30).optional(), fast: z.boolean().optional() }
const text = line(MAX.message)
const roadmapItem = z.strictObject({
  phaseId: id,
  title: line(MAX.roadmapTitle),
  description: line(MAX.roadmapDescription),
  status: z.enum(ROADMAP_STATUSES),
  plannedDate: z.iso.date().nullable(),
  steps: z.array(z.strictObject({ id: id.nullable(), title: line(MAX.roadmapStep) })).max(MAX.roadmapSteps),
})
const place = z.number().int().min(0)

export const rpc = {
  'auth.me': def('public', none),
  'auth.methods': def('public', none),
  'auth.checkSetupToken': def('public', args(token), 'auth'),
  'auth.createOwner': def('public', args(z.strictObject({ token, workspaceName: line(MAX.workspaceName), name: line(MAX.personName), email, password })), 'auth'),
  'auth.signIn': def('public', args(z.strictObject({ email, password })), 'auth'),
  'auth.signOut': def('public', none),
  'auth.requestPasswordReset': def('public', args(email), 'auth'),
  'auth.checkResetToken': def('public', args(token), 'auth'),
  'auth.resetPassword': def('public', args(z.strictObject({ token, password })), 'auth'),
  'auth.getInvite': def('public', args(token), 'auth'),
  'auth.acceptInvite': def('public', args(z.strictObject({ token, name: line(MAX.personName), password })), 'auth'),
  'auth.updateProfile': def('member', args(z.strictObject({ name: line(MAX.personName) }))),
  'auth.changePassword': def('member', args(z.strictObject({ current: password, next: password })), 'auth'),
  'auth.reauthenticate': def('member', args(password), 'auth'),

  'members.list': def('member', none),
  'members.remove': def('owner', args(id)),
  'members.invites': def('member', none),
  'members.invite': def('owner', args(email)),
  'members.resendInvite': def('owner', args(id)),
  'members.revokeInvite': def('owner', args(id)),

  'workspace.get': def('member', none),
  'workspace.update': def('owner', args(z.strictObject({ name: line(MAX.workspaceName), logo: line(300).nullable(), defaultPrompt: line(MAX.defaultPrompt), membersCanUseAi: z.boolean(), shareLinkDays: z.number().int().min(1).max(90) }).partial())),

  'roadmap.get': def('member', none),
  'roadmap.addPhase': def('owner', args(line(MAX.roadmapTitle))),
  'roadmap.renamePhase': def('owner', args(id, line(MAX.roadmapTitle))),
  'roadmap.movePhase': def('owner', args(id, place)),
  'roadmap.removePhase': def('owner', args(id)),
  'roadmap.addItem': def('owner', args(roadmapItem)),
  'roadmap.updateItem': def('owner', args(id, roadmapItem.partial())),
  'roadmap.moveItem': def('owner', args(id, place)),
  'roadmap.removeItem': def('owner', args(id)),
  'roadmap.setStepDone': def('owner', args(id, z.boolean())),

  'ai.connections': def('member', none),
  'ai.models': def('member', args(z.boolean().optional())),
  'ai.limits': def('member', args(z.boolean().optional())),
  'ai.usage': def('owner', none),
  'ai.startClaudeSignIn': def('reauth', none),
  'ai.completeClaudeSignIn': def('reauth', args(line(2000))),
  'ai.saveClaudeToken': def('reauth', args(line(2000))),
  'ai.startCodexSignIn': def('reauth', none),
  /** Waits up to 25 seconds, then answers null so the client asks again. */
  'ai.pollCodexSignIn': def('owner', none),
  'ai.cancelCodexSignIn': def('owner', none),
  'ai.disconnect': def('reauth', args(id)),

  'figma.get': def('member', none),
  'figma.connect': def('member', none, 'auth'),
  'figma.complete': def('member', args(line(4000)), 'auth'),
  'figma.cancel': def('member', none),
  'figma.disconnect': def('member', none),

  'forms.list': def('member', none),
  'forms.get': def('member', args(id)),
  'forms.create': def('member', args(z.strictObject({ title: line(MAX.formTitle).optional() }).optional())),
  'forms.saveDraft': def('member', args(z.strictObject({ formId: id, rev, draft: formSchema }))),
  'forms.publish': def('member', args(id)),
  'forms.setOpen': def('member', args(id, z.boolean())),
  'forms.duplicate': def('member', args(id)),
  'forms.remove': def('member', args(id)),
  'forms.submissions': def('member', args(id)),
  'forms.submission': def('member', args(id)),
  'forms.purgeSubmission': def('owner', args(id)),

  'publicForms.get': def('public', args(id)),
  'publicForms.submit': def('public', args(z.strictObject({ publicId: id, versionId: id, key: id, answers, trap: line(1000) })), 'submit'),

  'templates.list': def('member', none),
  'templates.get': def('member', args(id)),
  'templates.version': def('member', args(id)),
  'templates.create': def('member', args(z.strictObject({ name: line(MAX.templateName), description: line(MAX.templateDescription), category: line(MAX.templateCategory), files: templateFiles.optional() }))),
  'templates.updateDetails': def('member', args(id, z.strictObject({ name: line(MAX.templateName), description: line(MAX.templateDescription), category: line(MAX.templateCategory) }).partial())),
  'templates.validate': def('member', args(templateFiles)),
  'templates.saveDraft': def('member', args(z.strictObject({ templateId: id, rev, files: templateFiles }))),
  'templates.discardDraft': def('member', args(id)),
  'templates.publishVersion': def('member', args(id, line(MAX.versionNotes))),
  'templates.duplicate': def('member', args(id)),
  'templates.remove': def('member', args(id)),
  'templates.createProjectVersion': def('member', args(z.strictObject({ projectId: id, baseVersionId: id, files: templateFiles }))),

  'projects.list': def('member', none),
  'projects.get': def('member', args(id)),
  'projects.create': def('member', args(z.strictObject({ prompt: line(MAX.prompt) }))),
  'projects.updateDraft': def(
    'member',
    args(
      z.strictObject({
        projectId: id,
        rev,
        patch: z
          .strictObject({
            name: line(MAX.projectName),
            step: z.enum(['brief', 'template', 'review']),
            prompt: line(MAX.prompt),
            submissionId: id.nullable(),
            formId: id.nullable(),
            answers: z.array(z.strictObject({ id, label: line(MAX.briefLabel), value: line(MAX.briefAnswer) })).max(200),
            templateVersionId: id.nullable(),
          })
          .partial(),
      }),
    ),
  ),
  'projects.confirmBuild': def('member', args(id), 'ai'),
  'projects.rename': def('member', args(id, line(MAX.projectName))),
  'projects.duplicate': def('member', args(id)),
  'projects.remove': def('member', args(id)),
  'projects.updateContent': def('member', args(z.strictObject({ projectId: id, rev, content: pageContent, summary: line(MAX.revisionSummary) }))),
  'projects.revisions': def('member', args(id)),
  'projects.restoreRevision': def('member', args(id, rev)),

  'publishing.get': def('member', args(id)),
  'publishing.suggestSlug': def('member', args(id)),
  'publishing.checkSlug': def('member', args(id, line(200))),
  'publishing.publish': def('member', args(id, publishInput), 'heavy'),
  'publishing.updateLink': def('member', args(id, publishInput.partial())),
  'publishing.unpublish': def('member', args(id)),
  'publishing.rollback': def('member', args(id, id)),
  'publishing.createShareLink': def('member', args(id, z.strictObject({ label: line(MAX.shareLabel), days: z.number().int().min(1).max(90) }))),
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
  'threads.create': def('member', args(z.strictObject({ text, refs, ...choice })), 'ai'),
  'threads.send': def('member', args(id, z.strictObject({ text, refs, ...choice, fix: z.boolean().optional() })), 'ai'),
  'threads.rename': def('member', args(id, line(MAX.chatTitle))),
  'threads.remove': def('member', args(id)),
  'threads.stop': def('member', args(id)),
  'threads.continueRun': def('member', args(id, z.strictObject(choice).optional()), 'ai'),
  'threads.decide': def('member', args(id, z.boolean())),

  'search.query': def('member', args(line(MAX.search))),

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
