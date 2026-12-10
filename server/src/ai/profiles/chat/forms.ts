import { MAX, type AnswerValue, type FormDetail, type FormField, type FormSchema, type Id, type Submission } from '@pageflow/shared'
import { z } from 'zod'
import { checkPublishable, hasOptions } from '../../../forms/schema'
import type { Actor } from '../../../http/context'
import type { Services } from '../../../services'
import { newId } from '../../../util'
import { defineTool, ToolError, type AnyTool } from '../../contract'
import { ask, formRef, id, part, responseRef, rev } from '../access'
import { rows, type Detail } from '../details'
import { fileLine } from '../page'
import { dataPart, day, output, plural } from '../text'

const form = id.describe('Form id')
const formRev = rev.describe('Form revision from read_form or your last change')
const question = z.strictObject({
  type: z.enum(['short_text', 'long_text', 'email', 'url', 'phone', 'number', 'date', 'choice', 'checkboxes', 'dropdown', 'file', 'section']).describe('section is a heading'),
  label: z.string().min(1).max(MAX.questionLabel),
  help: z.string().max(MAX.questionHelp).optional(),
  required: z.boolean().optional(),
  options: z.array(z.string().max(MAX.option)).max(MAX.options).optional().describe('choice, checkboxes, dropdown: at least two'),
  placeholder: z.string().max(MAX.placeholder).optional(),
})
const title = z.string().min(1).max(MAX.formTitle)
const texts = {
  description: z.string().max(MAX.formDescription).optional(),
  submitLabel: z.string().max(MAX.submitLabel).optional(),
  thanksMessage: z.string().max(MAX.thanksMessage).optional(),
}
const changes = {
  title: title.optional(),
  ...texts,
  change: z.array(question.partial().extend({ id })).max(100).optional().describe('Questions to change: id and what is different'),
  add: z.array(question.extend({ after: id.optional().describe('Question id. Default: at the end') })).max(100).optional(),
  remove: z.array(id).max(100).optional().describe('Question ids'),
  order: z.array(id).max(100).optional().describe('Ids of all old questions that stay, in their new order'),
}
type Changes = z.infer<z.ZodObject<typeof changes>>

type Given<T> = { [K in keyof T]?: Exclude<T[K], undefined> }
const given = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Given<T>
const toField = (q: z.infer<typeof question>): FormField => ({ type: q.type, label: q.label, help: '', required: false, ...given(q), id: newId('q') })

/** The draft with a change put in. What a form may contain is the service's decision. */
function changed(draft: FormSchema, c: Changes): FormSchema {
  const old = new Set(draft.fields.map((f) => f.id))
  const missing = [...(c.change ?? []).map((q) => q.id), ...(c.remove ?? []), ...(c.order ?? []), ...(c.add ?? []).flatMap((q) => q.after ?? [])].find((q) => !old.has(q))
  if (missing !== undefined) throw new ToolError(`This form has no question with the id ${missing}.`)
  const patches = new Map((c.change ?? []).map((q) => [q.id, given(q)]))
  let fields = draft.fields
    .filter((f) => !c.remove?.includes(f.id))
    .map((f) => {
      const { options, ...rest }: FormField = { ...f, ...patches.get(f.id) }
      // Another type can make the old options meaningless.
      return options && hasOptions(rest) ? { ...rest, options } : rest
    })
  const { order } = c
  if (order) {
    if (order.length !== fields.length || fields.some((f) => !order.includes(f.id))) throw new ToolError('“order” needs every question that stays exactly once.')
    fields = fields.toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  }
  for (const { after, ...q } of c.add ?? []) {
    let place = after === undefined ? fields.length : fields.findIndex((f) => f.id === after) + 1
    if (place === 0 && after !== undefined) throw new ToolError(`The question ${after} is being removed, so nothing can come after it.`)
    // Several new ones after the same question keep their order.
    while (place < fields.length && !old.has(fields[place]!.id)) place++
    fields = fields.toSpliced(place, 0, toField(q))
  }
  return { ...draft, ...given({ title: c.title, description: c.description, submitLabel: c.submitLabel, thanksMessage: c.thanksMessage }), fields }
}

const questionLine = (f: FormField) =>
  [`- ${f.id} [${f.type}${f.required ? ', required' : ''}] ${f.label}`, f.help && `help: ${f.help}`, f.options && `options: ${f.options.join(' / ')}`, f.placeholder && `placeholder: ${f.placeholder}`].filter(Boolean).join(' | ')
/** Everything a visitor sees of a question. */
const questionText = (f: FormField) =>
  [f.label, `Type: ${f.type.replace('_', ' ')}${f.required ? ', required' : ''}`, f.help && `Help: ${f.help}`, f.placeholder && `Placeholder: ${f.placeholder}`, ...(f.options?.length ? ['Options:', ...f.options.map((o) => `- ${o}`)] : [])].filter(Boolean).join('\n')
const TEXTS = [['Title', 'title'], ['Description', 'description'], ['Button', 'submitLabel'], ['After sending', 'thanksMessage']] as const
/** For questions to the member: everything that differs between two versions of a form. Without an old one, the whole form. */
function formDetails(old: FormSchema | null, next: FormSchema): Detail[] {
  const before = new Map(old?.fields.map((f) => [f.id, f]))
  const left = new Set(next.fields.map((f) => f.id))
  const added = next.fields.filter((f) => !before.has(f.id))
  const edited = next.fields.filter((f) => before.has(f.id) && questionText(before.get(f.id)!) !== questionText(f))
  const removed = old?.fields.filter((f) => !left.has(f.id)) ?? []
  const names = (fields: FormField[]) => fields.map((f) => f.label).join('\n')
  // Where they would be if nothing was moved: what stays in its order, then what is new.
  const expected = [...(old?.fields.filter((f) => left.has(f.id)) ?? []), ...added].map((f) => f.id)
  return [
    ...TEXTS.flatMap(([label, key]) => (old?.[key] === next[key] || (!old && !next[key]) ? [] : [{ label, value: next[key], before: old?.[key] ?? '' }])),
    ...edited.map((f, i) => ({ label: `Changed question ${i + 1}`, value: questionText(f), before: questionText(before.get(f.id)!) })),
    ...added.map((f, i) => ({ label: `${old ? 'New question' : 'Question'} ${i + 1}`, value: questionText(f) })),
    ...(removed.length ? [{ label: 'Remove', value: names(removed) }] : []),
    ...(next.fields.some((f, i) => f.id !== expected[i]) ? [{ label: 'New order', value: names(next.fields) }] : []),
  ]
}
const asked = (schema: FormSchema) => schema.fields.filter((f) => f.type !== 'section')

export function formTools(s: Services): AnyTool[] {
  const get = (actor: Actor, formId: Id) => ask(s, actor, 'forms.get', formId)
  const link = (f: FormDetail) => `${s.config.app.origin}/f/${f.publicId}`
  /** The form as the model last saw it. */
  function current(actor: Actor, formId: Id, seen: number): FormDetail {
    const found = get(actor, formId)
    if (found.rev !== seen) throw new ToolError(`The form is at revision ${found.rev} now, not ${seen}, so nothing was done. Read it again first.`)
    return found
  }
  const stateOf = (f: FormDetail) =>
    f.live ? `${f.status === 'open' ? 'Open' : 'Closed'} with version ${f.live.number}. Its link is ${link(f)}.${f.hasUnpublishedChanges ? ' The draft has changes visitors don’t see yet.' : ''}` : 'Never opened, so visitors can’t see it yet.'
  const draftLines = ({ draft }: FormDetail) => [`Title: ${draft.title}`, `Description: ${draft.description}`, `Button: ${draft.submitLabel}`, `After sending: ${draft.thanksMessage}`, ...draft.fields.map(questionLine)]
  const about = (f: FormDetail) => ({ detail: formRef(f).label, target: formRef(f) })
  const saved = (f: FormDetail) => output(`Saved form ${f.id}. It is at revision ${f.rev}. ${stateOf(f)}\n${dataPart('form', draftLines(f), 1, 'read_form')}`, about(f))

  const answer = (value: AnswerValue | undefined) => (Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v : fileLine(s, v))).join('\n') : (value ?? ''))
  const responseLines = (r: Submission) => asked(r.schema).map((f) => `${f.label}\n${answer(r.answers[f.id]) || '(no answer)'}\n`)

  return [
    defineTool({
      name: 'read_form', effect: 'read', input: { form, part },
      description: 'A form’s draft with question ids, its revision, state and link.',
      label: () => 'Reading the form',
      run: (args, { actor }) => {
        const found = get(actor, args.form)
        return output(`Form ${found.id}, revision ${found.rev}. ${stateOf(found)} ${plural(found.responseCount, 'response')}.\n${dataPart('form', draftLines(found), args.part)}`, about(found))
      },
    }),
    defineTool({
      name: 'list_responses', effect: 'read', input: { form, part },
      description: 'The responses to a form, newest first.',
      label: () => 'Reading form responses',
      run: (args, { actor }) => {
        const found = get(actor, args.form)
        const all = ask(s, actor, 'forms.submissions', args.form)
        const lines = all.map((r) => `- ${r.id} ${day(r.createdAt)} ${JSON.stringify(r.label)}, ${r.usedByProjectIds.length ? `used by ${r.usedByProjectIds.join(', ')}` : 'not used in a project'}`)
        return output(`${plural(all.length, 'response')}.\n${dataPart('form responses', lines, args.part)}`, about(found))
      },
    }),
    defineTool({
      name: 'read_response', effect: 'read', input: { response: id, part },
      description: 'One client’s answers and files.',
      label: () => 'Reading a response',
      run: (args, { actor }) => {
        const found = ask(s, actor, 'forms.submission', args.response)
        return output(`Response ${found.id} to form ${found.formId}, sent ${day(found.createdAt)}.\n${dataPart('client response', responseLines(found), args.part)}`, { detail: found.label, target: responseRef(found) })
      },
    }),

    defineTool({
      name: 'create_form', effect: 'write', input: { title, ...texts, questions: z.array(question).min(1).max(MAX.questions) },
      description: 'Creates a form as a draft. Visitors see it only after publish_form. Ask for the business name first: the first written answer becomes the response’s name.',
      label: () => 'Creating a form',
      target: () => null,
      confirm: (args) => ({ title: `Create the form “${args.title}”?`, confirmLabel: 'Create form', details: [] }),
      run: ({ questions, title: name, ...rest }, scope) => {
        // Together, so a refused question doesn't leave an empty form behind.
        const made = s.db.tx(() => {
          const empty = ask(s, scope.actor, 'forms.create', { title: name })
          return ask(s, scope.actor, 'forms.saveDraft', { formId: empty.id, rev: empty.rev, draft: { ...empty.draft, ...given(rest), fields: questions.map(toField) } })
        })
        scope.created(formRef(made))
        return saved(made)
      },
    }),
    defineTool({
      name: 'edit_form', effect: 'write', input: { form, rev: formRev, ...changes },
      description: 'Changes a form’s draft. Send only what is different. Visitors keep the published version until publish_form.',
      label: () => 'Editing the form',
      target: (args, { actor }) => formRef(current(actor, args.form, args.rev)),
      confirm: ({ form: formId, rev: _rev, ...c }, { actor }) => {
        const now = get(actor, formId)
        // Ids that don't exist are found out here, before anyone is asked.
        return { title: `Edit the form “${formRef(now).label}”?`, confirmLabel: 'Make the change', details: rows(formDetails(now.draft, changed(now.draft, c))) }
      },
      run: ({ form: formId, rev: seen, ...c }, { actor }) => saved(ask(s, actor, 'forms.saveDraft', { formId, rev: seen, draft: changed(current(actor, formId, seen).draft, c) })),
    }),
    defineTool({
      name: 'publish_form', effect: 'publish', input: { form, rev: formRev },
      description: 'Publishes the draft and opens the form for anyone with its link. Always asks the member.',
      label: () => 'Opening the form',
      target: (args, { actor }) => {
        const now = current(actor, args.form, args.rev)
        // The service checks this too. Here it says what is missing before anyone is asked.
        checkPublishable(now.draft)
        return formRef(now)
      },
      confirm: (args, { actor }) => {
        const now = get(actor, args.form)
        const open = now.status === 'open'
        return {
          title: open ? `Publish the changes to “${now.title}”?` : `Open “${now.title}” for answers?`, confirmLabel: open ? 'Publish changes' : 'Open form',
          details: rows([{ label: 'Link', value: link(now) }, { label: 'Visitors', value: 'Anyone with the link can answer' }, { label: plural(asked(now.draft).length, 'question'), value: asked(now.draft).map((f) => f.label).join(', ') }, ...formDetails(now.live?.schema ?? null, now.draft)]),
        }
      },
      run: (args, { actor }) => {
        const now = ask(s, actor, 'forms.publish', args.form)
        return output(`${stateOf(now)} The form is at revision ${now.rev}.`, about(now))
      },
    }),
    defineTool({
      name: 'close_form', effect: 'destructive', input: { form },
      description: 'Stops a form from taking answers. Always asks the member.',
      label: () => 'Closing the form',
      target: (args, { actor }) => {
        const now = get(actor, args.form)
        if (now.status !== 'open') throw new ToolError('This form isn’t open, so there is nothing to close.')
        return formRef(now)
      },
      confirm: (args, { actor }) => ({ title: `Close “${get(actor, args.form).title}”?`, confirmLabel: 'Close form', details: [{ label: 'New visitors', value: 'See that the form is closed' }, { label: 'Responses', value: 'Stay where they are' }] }),
      run: (args, { actor }) => {
        const now = ask(s, actor, 'forms.setOpen', args.form, false)
        return output('The form is closed.', about(now))
      },
    }),
    defineTool({
      name: 'reopen_form', effect: 'publish', input: { form },
      description: 'Opens a closed form again with the version visitors had. Always asks the member.',
      label: () => 'Opening the form again',
      target: (args, { actor }) => {
        const now = get(actor, args.form)
        if (now.status !== 'closed') throw new ToolError(now.status === 'open' ? 'This form is already open.' : 'This form was never open. Use publish_form.')
        return formRef(now)
      },
      confirm: (args, { actor }) => {
        const now = get(actor, args.form)
        return {
          title: `Open “${now.title}” again?`, confirmLabel: 'Open form',
          details: rows([{ label: 'Link', value: link(now) }, { label: 'Visitors', value: 'Anyone with the link can answer' }, { label: 'Version', value: `${now.live?.number}${now.hasUnpublishedChanges ? ', without the changes in the draft' : ''}` }]),
        }
      },
      run: (args, { actor }) => {
        const now = ask(s, actor, 'forms.setOpen', args.form, true)
        return output(stateOf(now), about(now))
      },
    }),
  ]
}
