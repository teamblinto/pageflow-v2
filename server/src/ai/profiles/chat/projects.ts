import { MAX, type Id, type ProjectDetail, type ProjectDraftPatch, type TemplateVersion } from '@pageflow/shared'
import { z } from 'zod'
import type { Actor } from '../../../http/context'
import type { Services } from '../../../services'
import { defineTool, ToolError, type AnyTool } from '../../contract'
import { ask, call, id, part, projectRef, rev } from '../access'
import { rows } from '../details'
import { checkLines, checkPage, getProject, readBrief, readPage, versionOf, viewImage, viewProject, writePage } from '../page'
import { applyChange, changeDetails, changeInput } from '../slots'
import { dataPart, day, output, plural, shorten, untrusted } from '../text'
import { applyEdits, editDetails, edits } from './source'
import { assertValid } from './templates'

const project = id.describe('Project id')
const pageRev = rev.describe('Page revision from read_page or your last change')
const draftRev = rev.describe('Setup revision from read_project or your last change')
const setUp = {
  name: z.string().min(1).max(MAX.projectName).optional(),
  response: id.optional().describe('Response id. Its answers become the brief'),
  template: id.optional().describe('Template id for its newest version, or a version id'),
}

export function projectTools(s: Services): AnyTool[] {
  const get = (actor: Actor, projectId: Id) => getProject(s, actor, projectId)
  const about = (p: ProjectDetail) => ({ detail: p.name, target: projectRef(p) })

  /** A project in setup, as the model last saw it. */
  function inSetup(actor: Actor, projectId: Id, seen: number): ProjectDetail {
    const found = get(actor, projectId)
    if (found.status !== 'draft') throw new ToolError('This project has already been built, so its setup can’t be changed.')
    if (found.draftRev !== seen) throw new ToolError(`The setup is at revision ${found.draftRev} now, not ${seen}, so nothing was done. Read the project again first.`)
    return found
  }
  /** A page that can be changed, as the model last saw it. */
  function built(actor: Actor, projectId: Id, seen: number): ProjectDetail {
    const found = get(actor, projectId)
    if (found.status === 'draft') throw new ToolError('This project hasn’t been built yet. Use set_up_project and start_build.')
    if (found.status === 'building') throw new ToolError('This page is being built right now. Wait until that is finished.')
    if (found.rev !== seen) throw new ToolError(`The page is at revision ${found.rev} now, not ${seen}, so nothing was done. Read the page again first.`)
    return found
  }
  function versionFor(actor: Actor, given: Id): TemplateVersion {
    if (s.templates.findVersion(given)) return ask(s, actor, 'templates.version', given)
    const { latest } = ask(s, actor, 'templates.get', given)
    if (!latest) throw new ToolError('This template has no published version yet.')
    return latest
  }
  const versionName = (actor: Actor, v: TemplateVersion) => `${ask(s, actor, 'templates.get', v.templateId).name}, version ${v.number}`

  /** What the setup screen would save, and the step it would show next. */
  function patchFor(actor: Actor, args: { name?: string | undefined; prompt?: string | undefined; response?: Id | undefined; template?: Id | undefined }, now: ProjectDetail | null): ProjectDraftPatch {
    if (args.response) ask(s, actor, 'forms.submission', args.response)
    const version = args.template ? versionFor(actor, args.template) : null
    return {
      ...(args.name === undefined ? {} : { name: args.name }),
      ...(args.prompt === undefined ? {} : { prompt: args.prompt }),
      ...(args.response ? { submissionId: args.response } : {}),
      ...(version ? { templateVersionId: version.id } : {}),
      ...(version || now?.templateVersion ? { step: 'review' } : args.response ? { step: 'template' } : {}),
    }
  }
  const savedSetup = (p: ProjectDetail) =>
    output(`Saved project ${p.id}. Its setup is at revision ${p.draftRev}. ${p.templateVersion ? 'It can be built with start_build.' : 'It still needs a template before it can be built.'}`, about(p))
  const edited = (p: ProjectDetail, what: string) =>
    output(`${what} The page is at revision ${p.rev} now and uses template version ${p.templateVersion?.id}.${p.checks.length ? `\n${untrusted('page checks', checkLines(p.checks))}` : ''}`, about(p))

  const setUpTools = [
    defineTool({
      name: 'create_project', effect: 'write', input: { prompt: z.string().max(MAX.prompt).optional().describe('What to build. Default: the workspace’s standard request'), ...setUp },
      description: 'Creates a project in setup. Nothing is built until start_build.',
      label: () => 'Creating a project',
      target: () => null,
      confirm: (args) => ({ title: `Create ${args.name ? `the project “${args.name}”` : 'a project'}?`, confirmLabel: 'Create project', details: [] }),
      run: async ({ prompt = '', ...rest }, scope) => {
        // Checked first, so a wrong id doesn't leave an empty project behind.
        const patch = patchFor(scope.actor, rest, null)
        const made = await call(s, scope.actor, 'projects.create', { prompt })
        scope.created(projectRef(made))
        if (Object.keys(patch).length === 0) return savedSetup(made)
        return savedSetup(ask(s, scope.actor, 'projects.updateDraft', { projectId: made.id, rev: made.draftRev, patch }))
      },
    }),
    defineTool({
      name: 'set_up_project', effect: 'write',
      input: { project, rev: draftRev, prompt: z.string().min(1).max(MAX.prompt).optional().describe('What to build'), ...setUp, answers: z.array(z.strictObject({ id, value: z.string().max(MAX.briefAnswer) })).min(1).max(200).optional().describe('New text for answers in the brief, with ids from read_brief. Empty text takes an answer out') },
      description: 'Changes a project that isn’t built yet. Editing answers changes the project’s copy, never the client’s response.',
      label: () => 'Setting up the project',
      target: (args, { actor }) => {
        const now = inSetup(actor, args.project, args.rev)
        if (args.response && args.answers) throw new ToolError('Choose the response first, then read the brief and change its answers.')
        const unknown = args.answers?.find((a) => !now.brief.answers.some((b) => b.id === a.id))
        if (unknown) throw new ToolError(`The brief has no answer with the id ${unknown.id}.`)
        return projectRef(now)
      },
      confirm: (args, { actor }) => {
        const now = get(actor, args.project)
        return {
          title: `Change the setup of “${now.name}”?`, confirmLabel: 'Make the change',
          details: rows([
            ...(args.name === undefined ? [] : [{ label: 'Name', value: args.name, before: now.name }]),
            ...(args.prompt === undefined ? [] : [{ label: 'Request', value: args.prompt, before: now.brief.prompt }]),
            ...(args.response ? [{ label: 'Response', value: `${ask(s, actor, 'forms.submission', args.response).label}. Replaces the answers in the brief` }] : []),
            ...(args.template ? [{ label: 'Template', value: versionName(actor, versionFor(actor, args.template)), before: now.templateVersion ? versionName(actor, now.templateVersion) : '' }] : []),
            ...(args.answers ?? []).map((a) => {
              const old = now.brief.answers.find((b) => b.id === a.id)
              return { label: `Answer: ${old?.label}`, value: a.value || '(taken out)', before: old?.value ?? '' }
            }),
          ]),
        }
      },
      run: ({ project: projectId, rev: seen, answers, ...rest }, { actor }) => {
        const now = inSetup(actor, projectId, seen)
        const texts = new Map(answers?.map((a) => [a.id, a.value]))
        const brief = answers && now.brief.answers.map((a) => ({ ...a, value: texts.get(a.id) ?? a.value })).filter((a) => texts.get(a.id) !== '')
        return savedSetup(ask(s, actor, 'projects.updateDraft', { projectId, rev: seen, patch: { ...patchFor(actor, rest, now), ...(brief ? { answers: brief } : {}) } }))
      },
    }),
    defineTool({
      name: 'start_build', effect: 'publish', input: { project, rev: draftRev },
      description: 'Lets the AI write the first version of the page, in the project’s own conversation. Always asks the member.',
      label: () => 'Starting the build',
      target: (args, { actor }) => {
        const now = inSetup(actor, args.project, args.rev)
        versionOf(now)
        return projectRef(now)
      },
      confirm: (args, { actor }) => {
        const now = get(actor, args.project)
        return {
          title: `Build “${now.name}”?`, confirmLabel: 'Start the build',
          details: rows([
            { label: 'Template', value: versionName(actor, versionOf(now)) },
            { label: 'Brief', value: now.brief.answers.length ? `${plural(now.brief.answers.length, 'answer')}${now.clientName ? ` from ${now.clientName}` : ''}` : 'Only the request' },
            { label: 'Request', value: now.brief.prompt },
            // A chat can edit the answers of a project it made without asking, so here they are.
            ...(now.brief.answers.length ? [{ label: 'Answers', value: now.brief.answers.map((a) => `${a.label}\n${a.value}`).join('\n\n') }] : []),
            { label: 'After this', value: 'The brief can’t be changed any more' },
          ]),
        }
      },
      run: (args, { actor }) => {
        inSetup(actor, args.project, args.rev)
        const now = ask(s, actor, 'projects.confirmBuild', args.project)
        return output('The build has started or is waiting for its turn. It takes a few minutes and goes on without you, so don’t wait for it. The member can follow it in the project.', about(now))
      },
    }),
  ]

  const reading = [
    defineTool({
      name: 'read_project', effect: 'read', input: { project },
      description: 'A project’s state, setup and page revisions, template, response, checks and page link.',
      label: () => 'Reading the project',
      run: (args, { actor }) => {
        const p = get(actor, args.project)
        const v = p.templateVersion
        const lines = [
          `Name: ${p.name}`,
          ...(p.clientName ? [`Client: ${p.clientName}`] : []),
          ...(p.templateName ? [`Template: ${p.templateName}`] : []),
          ...(p.checks.length ? ['Open checks:', checkLines(p.checks)] : []),
        ]
        const facts = [
          `Project ${p.id}. State: ${p.status.replace('_', ' ')}.`,
          p.status === 'draft' ? `Setup revision: ${p.draftRev}.` : `Page revision: ${p.rev}.`,
          v ? `Template id ${v.templateId}, version ${v.number} with id ${v.id}${v.projectId ? ', only for this project' : ''}.` : 'No template yet.',
          p.brief.submissionId ? `Brief from response ${p.brief.submissionId}.` : 'No response chosen.',
          p.publication ? `Live and ${p.publication.state} at ${p.publication.slug}${p.publication.hasChanges ? ', without the newest changes' : ''}.` : 'Not live.',
        ]
        return output(`${facts.join(' ')}\n${dataPart('project', lines)}`, about(p))
      },
    }),
    defineTool({
      name: 'read_brief', effect: 'read', input: { project, part },
      description: 'What was asked for, the client’s answers with their ids, and the client’s files.',
      label: () => 'Reading the brief',
      run: (args, { actor }) => {
        const p = get(actor, args.project)
        return { ...readBrief(s, actor, p, args.part, true), target: projectRef(p) }
      },
    }),
    defineTool({
      name: 'read_page', effect: 'read', input: { project, part },
      description: 'A page’s revision and every slot with its type, limits, sample and current value, the sections and the theme.',
      label: () => 'Reading the page',
      run: (args, { actor }) => {
        const p = get(actor, args.project)
        return { ...readPage(p, args.part), ...about(p) }
      },
    }),
    defineTool({
      name: 'list_revisions', effect: 'read', input: { project, part },
      description: 'A page’s history, newest first.',
      label: () => 'Reading the history',
      run: (args, { actor }) => {
        const p = get(actor, args.project)
        const all = ask(s, actor, 'projects.revisions', args.project)
        const lines = all.map((r) => `- Revision ${r.rev}, ${day(r.createdAt)}, ${r.kind}${r.author.type === 'ai' ? ' by AI' : ''}${r.published ? ', was published' : ''}${r.templateVersionId === p.templateVersion?.id ? '' : `, template version ${r.templateVersionId}`}: ${shorten(r.summary, 200)}`)
        return output(`${plural(all.length, 'revision')}.\n${dataPart('page history', lines, args.part)}`, about(p))
      },
    }),
    defineTool({
      name: 'check_page', effect: 'read', input: { project },
      description: 'Checks a saved page on mobile and desktop.',
      label: () => 'Checking the page',
      run: (args, { actor }) => checkPage(s, actor, args.project),
    }),
    defineTool({
      name: 'view_page', effect: 'read', input: { project, screen: z.enum(['mobile', 'desktop']), part },
      description: 'Screenshots of a saved page.',
      label: () => 'Looking at the page',
      run: (args, { actor }) => viewProject(s, actor, args.project, args.screen, args.part),
    }),
    defineTool({
      name: 'view_image', effect: 'read', input: { src: z.string().max(200).describe('/media/… from a brief, response or page') },
      description: 'Shows an uploaded picture.',
      label: () => 'Looking at a picture',
      run: (args) => viewImage(s, args.src),
    }),
  ]

  const changing = [
    defineTool({
      name: 'rename_project', effect: 'write', input: { project, name: z.string().min(1).max(MAX.projectName) },
      description: 'Changes a project’s name in Pageflow. The page and its link stay the same.',
      label: () => 'Renaming the project',
      target: (args, { actor }) => projectRef(get(actor, args.project)),
      confirm: (args, { actor }) => ({ title: `Rename “${get(actor, args.project).name}”?`, confirmLabel: 'Rename', details: rows([{ label: 'New name', value: args.name, before: get(actor, args.project).name }]) }),
      run: (args, { actor }) => output('Renamed.', about(ask(s, actor, 'projects.rename', args.project, args.name))),
    }),
    defineTool({
      name: 'write_page', effect: 'write', input: { project, rev: pageRev, ...changeInput },
      description: 'Saves changes to a built page. Send only what changes. Visitors see them after publish_page.',
      label: () => 'Updating the page',
      target: (args, { actor }) => projectRef(built(actor, args.project, args.rev)),
      confirm: ({ project: projectId, rev: _rev, ...change }, { actor }) => {
        const now = get(actor, projectId)
        // A section that doesn't exist is found out before anyone is asked.
        applyChange(versionOf(now), now.content ?? versionOf(now).sample, change)
        return { title: `Edit “${now.name}”?`, confirmLabel: 'Make the change', details: rows(changeDetails(versionOf(now), now.content, change)) }
      },
      run: ({ project: projectId, rev: seen, ...change }, scope) => {
        const { diff, ...result } = writePage(s, scope, { projectId, rev: seen, change, kind: 'request', summary: (d) => `Changed ${d.changed.join(', ') || 'the page'}` })
        return { ...result, detail: diff?.changed.length ? diff.changed.join(', ') : (result.detail ?? ''), target: projectRef(get(scope.actor, projectId)) }
      },
    }),
    defineTool({
      name: 'restore_revision', effect: 'write', input: { project, rev: pageRev, to: rev.describe('Revision to bring back, from list_revisions') },
      description: 'Brings back an earlier revision as a new one. Nothing in the history is lost.',
      label: (args) => `Restoring revision ${args.to}`,
      target: (args, { actor }) => {
        const now = built(actor, args.project, args.rev)
        // Another template is a bigger step, and replacing one always asks.
        if (s.projects.revision(now.id, args.to).version.id !== now.templateVersion?.id) throw new ToolError('That revision used another template version. Use replace_template first, or let the member restore it in the project’s history.')
        return projectRef(now)
      },
      confirm: (args, { actor }) => {
        const now = get(actor, args.project)
        const old = ask(s, actor, 'projects.revisions', args.project).find((r) => r.rev === args.to)
        return { title: `Restore an earlier version of “${now.name}”?`, confirmLabel: 'Restore', details: rows([{ label: 'Version', value: `Revision ${args.to}, ${old?.summary}` }, { label: 'Today’s version', value: 'Stays in the history' }]) }
      },
      run: (args, { actor }) => {
        built(actor, args.project, args.rev)
        return edited(ask(s, actor, 'projects.restoreRevision', args.project, args.to), 'Restored.')
      },
    }),
    defineTool({
      name: 'replace_template', effect: 'destructive', input: { project, rev: pageRev, template: id.describe('Template id for its newest version, or a version id') },
      description: 'Moves a built page to another template or version. Text that has no place there is dropped. Always asks the member.',
      label: () => 'Replacing the template',
      target: (args, { actor }) => {
        const now = built(actor, args.project, args.rev)
        if (versionFor(actor, args.template).id === now.templateVersion?.id) throw new ToolError('The page already uses this version.')
        return projectRef(now)
      },
      confirm: (args, { actor }) => {
        const now = get(actor, args.project)
        return {
          title: `Replace the template of “${now.name}”?`, confirmLabel: 'Replace template',
          details: rows([
            { label: 'From', value: versionName(actor, versionOf(now)) },
            { label: 'To', value: versionName(actor, versionFor(actor, args.template)) },
            { label: 'Content', value: 'What fits is kept. Other places get the new template’s sample text' },
            { label: 'Today’s version', value: 'Stays in the history' },
          ]),
        }
      },
      run: (args, scope) => {
        built(scope.actor, args.project, args.rev)
        const version = versionFor(scope.actor, args.template)
        return edited(s.projects.changeTemplate(scope.actor, { projectId: args.project, versionId: version.id, summary: 'Replaced the template', runId: scope.run.id }), 'Replaced.')
      },
    }),
    defineTool({
      name: 'edit_project_template', effect: 'destructive', input: { project, version: id.describe('The project’s current template version id, from read_project'), edits },
      description: 'Changes the template’s code for one project only, as a version of its own. The template and other projects stay the same. Always asks the member.',
      label: () => 'Changing the project’s template',
      target: (args, { actor }) => {
        const now = get(actor, args.project)
        const version = versionOf(now)
        if (now.status === 'building') throw new ToolError('This page is being built right now. Wait until that is finished.')
        if (version.id !== args.version) throw new ToolError(`The project uses template version ${version.id} now, so nothing was done. Read it again first.`)
        assertValid(ask(s, actor, 'templates.validate', applyEdits(version.files, args.edits)))
        return projectRef(now)
      },
      confirm: (args, { actor }) => ({
        title: `Change the template only for “${get(actor, args.project).name}”?`, confirmLabel: 'Change template',
        details: rows([{ label: 'Newer template versions', value: 'Won’t include this change' }, { label: 'Content', value: 'What still fits is kept' }, ...editDetails(versionOf(get(actor, args.project)).files, args.edits)]),
      }),
      run: (args, { actor }) => {
        const { files } = versionOf(get(actor, args.project))
        ask(s, actor, 'templates.createProjectVersion', { projectId: args.project, baseVersionId: args.version, files: applyEdits(files, args.edits) })
        return edited(get(actor, args.project), 'Changed.')
      },
    }),
  ]
  return [...reading, ...setUpTools, ...changing]
}
