import { ApiError, MAX, readTemplate, type Id, type TemplateDetail, type TemplateFiles, type TemplateIssue } from '@pageflow/shared'
import { z } from 'zod'
import type { Actor } from '../../../http/context'
import { nestingChecked } from '../../../preview/pages'
import type { Services } from '../../../services'
import { defineTool, ToolError, type AnyTool } from '../../contract'
import { ask, id, part, rev, templateRef } from '../access'
import { rows } from '../details'
import { viewPage } from '../page'
import { pageLines } from '../slots'
import { dataPart, day, output, plural, untrusted } from '../text'
import { applyEdits, editDetails, edits, file, fileDetails, FILE_NAMES, findText, readLines, sizes } from './source'

const template = id.describe('Template id')
const draftRev = rev.describe('Draft revision from read_template or your last change')
const version = id.optional().describe('Version id. Default: the draft, or the newest version if there is none')
const code = z.string().max(MAX.templateFile)
const details = { name: z.string().min(1).max(MAX.templateName), description: z.string().max(MAX.templateDescription), category: z.string().max(MAX.templateCategory).describe('Such as Services, Product or Event') }
const NO_FILES: TemplateFiles = { 'index.html': '', 'styles.css': '', 'script.js': '' }

const MAX_ISSUES = 40
const where = (i: TemplateIssue) => `${i.file}${i.line ? ` line ${i.line}` : ''}`
function issueText(issues: TemplateIssue[]): string {
  if (issues.length === 0) return 'The files are valid.'
  const errors = issues.some((i) => i.severity === 'error')
  const lines = issues.slice(0, MAX_ISSUES).map((i) => `- ${i.severity}: ${where(i)}: ${i.message}`)
  return `${errors ? 'Errors have to be fixed before a version can be published' : 'Valid, with warnings'}:\n${untrusted('template check', lines.join('\n'))}${issues.length > MAX_ISSUES ? `\nAnd ${issues.length - MAX_ISSUES} more.` : ''}`
}
export function assertValid(issues: TemplateIssue[]): void {
  const errors = issues.filter((i) => i.severity === 'error').slice(0, MAX_ISSUES)
  if (errors.length) throw new ApiError('invalid', 'The template has errors that have to be fixed first.', Object.fromEntries(errors.map((i, n) => [`${n + 1}. ${where(i)}`, i.message])))
}

export function templateTools(s: Services): AnyTool[] {
  const get = (actor: Actor, templateId: Id) => ask(s, actor, 'templates.get', templateId)
  const filesOf = (t: TemplateDetail) => t.draft?.files ?? t.latest?.files ?? NO_FILES
  /** The files someone means, and what to call them. */
  function source(actor: Actor, templateId: Id, versionId?: Id) {
    const found = get(actor, templateId)
    if (!versionId) return { found, files: filesOf(found), what: found.draft ? 'the draft' : found.latest ? `version ${found.latest.number}` : 'the empty draft' }
    const pinned = ask(s, actor, 'templates.version', versionId)
    if (pinned.templateId !== templateId) throw new ToolError('This version belongs to another template.')
    return { found, files: pinned.files, what: `version ${pinned.number}${pinned.projectId ? ', only for one project' : ''}` }
  }
  /** The draft someone wants to change, as they last saw it. */
  function current(actor: Actor, templateId: Id, seen: number): TemplateDetail {
    const found = get(actor, templateId)
    if (found.draftRev !== seen) throw new ToolError(`The draft is at revision ${found.draftRev} now, not ${seen}, so nothing was done. Read it again first.`)
    return found
  }
  const validate = (actor: Actor, files: TemplateFiles) => ask(s, actor, 'templates.validate', files)
  const saved = (actor: Actor, t: TemplateDetail, detail: string) =>
    output(`Saved ${t.id}. The draft is at revision ${t.draftRev}.\n${issueText(validate(actor, filesOf(t)))}`, { detail, target: templateRef(t) })

  return [
    defineTool({
      name: 'read_template', effect: 'read', input: { template, version, part },
      description: 'A template’s details, versions, draft revision, problems, file sizes and editable places. Not its code.',
      label: () => 'Reading the template',
      run: (args, { actor }) => {
        const { found, files, what } = source(actor, args.template, args.version)
        const lines = [
          `Name: ${found.name}`, `Category: ${found.category}`, `Description: ${found.description}`,
          ...found.versions.map((v) => `Version ${v.number}: ${v.id}, ${day(v.createdAt)}${v.notes ? `, ${v.notes}` : ''}`),
          `Editable places in ${what}:`,
          ...pageLines(nestingChecked(() => readTemplate(files['index.html'])), null),
        ]
        return output(
          `Template ${found.id}. Draft revision ${found.draftRev}. ${found.draft ? 'It has unpublished changes.' : 'No unpublished changes; an edit starts from the newest version.'} Used by ${plural(found.projectCount, 'project')}.\n${sizes(files)}\n${dataPart('template', lines, args.part)}\n${issueText(validate(actor, files))}`,
          { detail: found.name, target: templateRef(found) },
        )
      },
    }),
    defineTool({
      name: 'read_template_file', effect: 'read',
      input: { template, version, file, from: z.number().int().min(1).optional().describe('First line'), lines: z.number().int().min(1).max(2000).optional(), column: z.number().int().min(1).optional().describe('Reads on inside one very long line') },
      description: 'Part of a template file. Each line starts with its number and a tab, which aren’t in the file.',
      label: (args) => `Reading ${args.file}`,
      run: (args, { actor }) => {
        const { found, files, what } = source(actor, args.template, args.version)
        const { text, note } = readLines(files[args.file], args)
        return output(`${args.file} of ${what}. Draft revision ${found.draftRev}. ${note}\n${untrusted('template file', text)}`, { detail: note.split('.')[0] ?? '', target: templateRef(found) })
      },
    }),
    defineTool({
      name: 'find_in_template', effect: 'read', input: { template, version, text: z.string().min(1).max(300), file: file.optional() },
      description: 'Where a text is in a template’s files, ignoring case.',
      label: () => 'Searching the template',
      run: (args, { actor }) => {
        const { found, files, what } = source(actor, args.template, args.version)
        const { rows: matches, total } = findText(files, args.file ? [args.file] : FILE_NAMES, args.text)
        const count = plural(total, 'match', 'matches')
        return output(total ? `${count} in ${what}${total > matches.length ? `, the first ${matches.length}` : ''}:\n${untrusted('template file', matches.join('\n'))}` : `No matches in ${what}.`, { detail: count, target: templateRef(found) })
      },
    }),
    defineTool({
      name: 'view_template', effect: 'read', input: { template, version, screen: z.enum(['mobile', 'desktop']), part },
      description: 'Screenshots of a template with its sample content.',
      label: () => 'Looking at the template',
      run: (args, { actor }) => {
        const { files } = source(actor, args.template, args.version)
        return viewPage(s, { files, content: nestingChecked(() => readTemplate(files['index.html'])).sample }, args.screen, args.part)
      },
    }),

    defineTool({
      name: 'create_template', effect: 'write', input: { ...details, html: code.optional(), css: code.optional(), js: code.optional() },
      description: 'Creates a template as a draft. Without html, css and js it starts from a small valid example.',
      label: () => 'Creating a template',
      target: () => null,
      confirm: (args) => ({ title: `Create the template “${args.name}”?`, confirmLabel: 'Create template', details: [] }),
      run: ({ html, css, js, ...rest }, scope) => {
        if (html === undefined && (css !== undefined || js !== undefined)) throw new ToolError('Send the html too, so that the files belong together.')
        const made = ask(s, scope.actor, 'templates.create', { ...rest, ...(html === undefined ? {} : { files: { 'index.html': html, 'styles.css': css ?? '', 'script.js': js ?? '' } }) })
        scope.created(templateRef(made))
        return saved(scope.actor, made, made.name)
      },
    }),
    defineTool({
      name: 'edit_template', effect: 'write', input: { template, rev: draftRev, edits },
      description: 'Replaces exact pieces of text in the draft’s files. All edits are made, or none.',
      label: () => 'Editing the template',
      target: (args, { actor }) => templateRef(current(actor, args.template, args.rev)),
      confirm: (args, { actor }) => {
        const now = get(actor, args.template)
        // A text that isn't there is found out here, before anyone is asked.
        return { title: `Edit the draft of “${now.name}”?`, confirmLabel: 'Make the change', details: rows(editDetails(filesOf(now), args.edits)) }
      },
      run: (args, { actor }) => {
        const files = applyEdits(filesOf(current(actor, args.template, args.rev)), args.edits)
        return saved(actor, ask(s, actor, 'templates.saveDraft', { templateId: args.template, rev: args.rev, files }), plural(args.edits.length, 'change'))
      },
    }),
    defineTool({
      name: 'write_template_file', effect: 'write', input: { template, rev: draftRev, file, content: code },
      description: 'Replaces a whole file of the draft. For small changes use edit_template.',
      label: (args) => `Writing ${args.file}`,
      target: (args, { actor }) => templateRef(current(actor, args.template, args.rev)),
      confirm: (args, { actor }) => {
        const now = get(actor, args.template)
        const changes = fileDetails(filesOf(now), { ...filesOf(now), [args.file]: args.content })
        return { title: `Replace ${args.file} in the draft of “${now.name}”?`, confirmLabel: 'Replace file', details: rows(changes.length ? changes : [{ label: args.file, value: 'No difference' }]) }
      },
      run: (args, { actor }) => {
        const files = { ...filesOf(current(actor, args.template, args.rev)), [args.file]: args.content }
        return saved(actor, ask(s, actor, 'templates.saveDraft', { templateId: args.template, rev: args.rev, files }), args.file)
      },
    }),
    defineTool({
      name: 'edit_template_details', effect: 'write', input: { template, name: details.name.optional(), description: details.description.optional(), category: details.category.optional() },
      description: 'Changes a template’s name, description or category.',
      label: () => 'Changing the template’s details',
      target: (args, { actor }) => templateRef(get(actor, args.template)),
      confirm: ({ template: templateId, ...patch }, { actor }) => {
        const now = get(actor, templateId)
        const fields = [['Name', now.name, patch.name], ['Description', now.description, patch.description], ['Category', now.category, patch.category]] as const
        return { title: `Change the details of “${now.name}”?`, confirmLabel: 'Make the change', details: rows(fields.flatMap(([label, from, to]) => (to === undefined ? [] : [{ label, value: to, before: from }]))) }
      },
      run: ({ template: templateId, ...patch }, { actor }) => {
        const now = ask(s, actor, 'templates.updateDetails', templateId, patch)
        return output('Saved.', { detail: now.name, target: templateRef(now) })
      },
    }),
    defineTool({
      name: 'publish_template', effect: 'publish', input: { template, rev: draftRev, notes: z.string().max(MAX.versionNotes).describe('What changed, for the team') },
      description: 'Makes the draft a new version that projects can use. Always asks the member.',
      label: () => 'Publishing the template',
      target: (args, { actor }) => {
        const now = current(actor, args.template, args.rev)
        if (!now.draft) throw new ToolError('There are no changes to publish.')
        assertValid(validate(actor, now.draft.files))
        return templateRef(now)
      },
      confirm: (args, { actor }) => {
        const now = get(actor, args.template)
        const changes = fileDetails(now.latest?.files ?? NO_FILES, filesOf(now))
        return {
          title: `Publish a new version of “${now.name}”?`, confirmLabel: 'Publish version',
          details: rows([{ label: 'Version', value: String((now.latest?.number ?? 0) + 1) }, { label: 'Notes', value: args.notes }, { label: 'New projects', value: 'Can use this version' }, { label: 'Existing projects', value: 'Keep the version they have' }, ...(changes.length ? changes : [{ label: 'Files', value: `The same as version ${now.latest?.number}` }])]),
        }
      },
      run: (args, { actor }) => {
        const now = ask(s, actor, 'templates.publishVersion', args.template, args.notes)
        return output(`Published version ${now.latest?.number} with id ${now.latest?.id}. The draft revision is ${now.draftRev}.`, { detail: `${now.name}, version ${now.latest?.number}`, target: templateRef(now) })
      },
    }),
    defineTool({
      name: 'discard_template_draft', effect: 'destructive', input: { template, rev: draftRev },
      description: 'Throws away a template’s unpublished changes. Always asks the member.',
      label: () => 'Discarding the draft',
      target: (args, { actor }) => {
        const now = current(actor, args.template, args.rev)
        if (!now.draft) throw new ToolError('There are no unpublished changes.')
        return templateRef(now)
      },
      confirm: (args, { actor }) => {
        const now = get(actor, args.template)
        return { title: `Discard the unpublished changes to “${now.name}”?`, confirmLabel: 'Discard changes', details: [{ label: 'Unpublished changes', value: 'Can’t be brought back' }, { label: 'Published', value: now.latest ? `Version ${now.latest.number} stays as it is` : 'Nothing yet, so the template will be empty' }] }
      },
      run: (args, { actor }) => {
        const now = ask(s, actor, 'templates.discardDraft', args.template)
        return output(`Discarded. The draft revision is ${now.draftRev}.`, { detail: now.name, target: templateRef(now) })
      },
    }),
  ]
}
