import type { AssetRef, Id, TrashItem } from '@pageflow/shared'
import { z } from 'zod'
import { assertOwner, type Actor } from '../../../http/context'
import type { Services } from '../../../services'
import { defineTool, ToolError, type AnyTool } from '../../contract'
import { ask, formRef, id, part, projectRef, refOf, templateRef } from '../access'
import { rows } from '../details'
import { dataPart, day, output, plural } from '../text'

const kind = z.enum(['project', 'form', 'template'])
type Kind = z.infer<typeof kind>

const LISTS = ['projects', 'forms', 'templates', 'trash'] as const
const PURGED: Record<Kind | 'submission', string> = {
  project: 'Its page, history and published versions are deleted too',
  form: 'All its responses and their files are deleted too',
  template: 'Projects that use it keep their version',
  submission: 'The answers and files are deleted. Projects made from it keep their copy of the text',
}

export function libraryTools(s: Services): AnyTool[] {
  function trashed(actor: Actor, of: Kind, assetId: Id): TrashItem {
    const found = ask(s, actor, 'trash.list').find((i) => i.kind === of && i.id === assetId)
    if (!found) throw new ToolError(`There is no ${of} with this id in the trash.`)
    return found
  }
  const trashRef = (i: TrashItem): AssetRef => ({ kind: i.kind, id: i.id, label: i.label })

  function listLines(actor: Actor, what: (typeof LISTS)[number]): string[] {
    if (what === 'projects')
      return ask(s, actor, 'projects.list').map((p) => `- ${p.id} ${JSON.stringify(p.name)}: ${p.status.replace('_', ' ')}, ${p.publication ? `live and ${p.publication.state} at ${p.publication.slug}` : 'not live'}${p.templateName ? `, template ${JSON.stringify(p.templateName)}` : ''}, changed ${day(p.updatedAt)}`)
    if (what === 'forms') return ask(s, actor, 'forms.list').map((f) => `- ${f.id} ${JSON.stringify(f.title)}: ${f.status}, ${plural(f.questionCount, 'question')}, ${plural(f.responseCount, 'response')}, changed ${day(f.updatedAt)}`)
    if (what === 'templates')
      return ask(s, actor, 'templates.list').map((t) => `- ${t.id} ${JSON.stringify(t.name)}: ${t.category}, ${t.latest ? `version ${t.latest.number}` : 'not published'}${t.hasDraft ? ', has a draft' : ''}, used by ${plural(t.projectCount, 'project')}. ${t.description}`)
    return ask(s, actor, 'trash.list').map((i) => `- ${i.kind} ${i.id} ${JSON.stringify(i.label)}: deleted ${day(i.deletedAt)}, gone for good on ${day(i.purgesAt)}`)
  }
  function copy(actor: Actor, of: Kind, assetId: Id): AssetRef {
    if (of === 'project') return projectRef(ask(s, actor, 'projects.duplicate', assetId))
    if (of === 'form') return formRef(ask(s, actor, 'forms.duplicate', assetId))
    return templateRef(ask(s, actor, 'templates.duplicate', assetId))
  }
  /** What deleting means for people outside the workspace and for other things in it. */
  function consequences(actor: Actor, of: Kind, assetId: Id): { label: string; value: string }[] {
    if (of === 'project') return ask(s, actor, 'publishing.get', assetId)?.live ? [{ label: 'Live page', value: 'Goes offline immediately' }] : []
    if (of === 'template') return [{ label: 'Projects that use it', value: 'Keep their version' }]
    const form = ask(s, actor, 'forms.get', assetId)
    return [...(form.status === 'open' ? [{ label: 'Form link', value: 'Stops working immediately' }] : []), { label: 'Responses', value: `${form.responseCount}, kept with the form` }]
  }

  return [
    defineTool({
      name: 'search', effect: 'read', input: { text: z.string().max(200).describe('Part of a name. Empty shows the newest') },
      description: 'Finds projects, forms, templates and responses by name. At most 24.',
      label: () => 'Searching the workspace',
      run: (args, { actor }) => {
        const found = ask(s, actor, 'search.query', args.text)
        const count = plural(found.length, 'result')
        return output(found.length ? `${count}. “submission” is a response.\n${dataPart('names in the workspace', found.map((r) => `- ${r.kind} ${r.id} ${JSON.stringify(r.label)}: ${r.hint}`))}` : 'Nothing found.', { detail: count })
      },
    }),
    defineTool({
      name: 'list_assets', effect: 'read', input: { what: z.enum(LISTS), part },
      description: 'Everything of one kind, with its state.',
      label: (args) => (args.what === 'trash' ? 'Looking through the trash' : `Looking through the ${args.what}`),
      run: (args, { actor }) => {
        const lines = listLines(actor, args.what)
        return output(lines.length ? `${lines.length} in total.\n${dataPart('names in the workspace', lines, args.part)}` : 'There are none.', { detail: `${lines.length} in total` })
      },
    }),
    defineTool({
      name: 'duplicate', effect: 'write', input: { kind, id },
      description: 'Makes a copy of a project, form or template. The copy isn’t public, and the original stays the same.',
      label: (args) => `Copying the ${args.kind}`,
      target: () => null,
      confirm: (args, { actor }) => ({ title: `Copy “${refOf(s, actor, args.kind, args.id).label}”?`, confirmLabel: 'Copy', details: [] }),
      run: (args, scope) => {
        const made = copy(scope.actor, args.kind, args.id)
        scope.created(made)
        return output(`Made ${made.kind} ${made.id}.`, { detail: made.label, target: made })
      },
    }),
    defineTool({
      name: 'move_to_trash', effect: 'destructive', input: { kind, id },
      description: 'Deletes a project, form or template. It can be restored for 30 days. Always asks the member.',
      label: (args) => `Deleting the ${args.kind}`,
      target: (args, { actor }) => refOf(s, actor, args.kind, args.id),
      confirm: (args, { actor }) => ({
        title: `Delete “${refOf(s, actor, args.kind, args.id).label}”?`, confirmLabel: `Delete ${args.kind}`,
        details: rows([{ label: 'Moves to', value: 'Trash, kept for 30 days' }, ...consequences(actor, args.kind, args.id)]),
      }),
      run: (args, { actor }) => {
        const { label } = refOf(s, actor, args.kind, args.id)
        ask(s, actor, `${args.kind}s.remove`, args.id)
        return output('It is in the trash now and can be restored for 30 days.', { detail: label })
      },
    }),
    defineTool({
      name: 'restore_from_trash', effect: 'write', input: { kind, id },
      description: 'Brings something back from the trash. A project’s page stays offline until it is published again.',
      label: (args) => `Restoring the ${args.kind}`,
      target: (args, { actor }) => trashRef(trashed(actor, args.kind, args.id)),
      confirm: (args, { actor }) => ({
        title: `Restore “${trashed(actor, args.kind, args.id).label}”?`, confirmLabel: 'Restore',
        details: args.kind === 'project' ? [{ label: 'Page', value: 'Stays offline until it is published again' }] : [],
      }),
      run: (args, { actor }) => {
        ask(s, actor, 'trash.restore', args.kind, args.id)
        const ref = refOf(s, actor, args.kind, args.id)
        return output('Restored.', { detail: ref.label, target: ref })
      },
    }),
    defineTool({
      name: 'purge', effect: 'destructive', input: { kind: z.enum(['project', 'form', 'template', 'submission']).describe('submission is a response'), id },
      description: 'Deletes something in the trash, or a client’s response, for good. Only for the owner. Always asks.',
      label: () => 'Deleting for good',
      target: (args, { actor }) => {
        // The service checks this too. Here it keeps a member from being asked something they can't allow.
        assertOwner(actor)
        return args.kind === 'submission' ? refOf(s, actor, 'submission', args.id) : trashRef(trashed(actor, args.kind, args.id))
      },
      confirm: (args, { actor }) => {
        const { label } = args.kind === 'submission' ? refOf(s, actor, 'submission', args.id) : trashed(actor, args.kind, args.id)
        return { title: `Permanently delete “${label}”?`, confirmLabel: 'Delete permanently', details: [{ label: 'What happens', value: PURGED[args.kind] }, { label: 'Undo', value: 'Not possible' }] }
      },
      run: (args, { actor }) => {
        if (args.kind === 'submission') ask(s, actor, 'forms.purgeSubmission', args.id)
        else ask(s, actor, 'trash.purge', args.kind, args.id)
        return output('Deleted for good.', { detail: 'Can’t be undone' })
      },
    }),
  ]
}
