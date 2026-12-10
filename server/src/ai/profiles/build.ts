import { ApiError, type Id, type MessagePart, type PageContent, type ProjectDetail, type RunProgress } from '@pageflow/shared'
import { z } from 'zod'
import type { Services } from '../../services'
import { defineTool, ToolError, type AnyTool, type RunProfile, type RunScope } from '../contract'
import { part, projectRef, rev } from './access'
import { BUILD_SYSTEM, buildPrompt, NOTHING_WRITTEN, repairPrompt } from './buildPrompt'
import { rows } from './details'
import { figmaTools } from './figma'
import { checkPage, getProject, projectImages, readBrief, readPage, versionOf, viewImage, viewProject, writePage } from './page'
import { changeDetails, changeInput, difference } from './slots'
import { shorten } from './text'

/** Set by the projects service after an interrupted build. A build that finishes takes it away. */
const INTERRUPTED = 'interrupted'
const lowerList = (names: string[]) => (names.length > 3 ? `${names.length} sections` : names.join(', ').toLowerCase())

/** The one project of this thread. It comes from the server, never from the model. */
function projectOf(thread: Pick<RunScope['thread'], 'projectId'>): Id {
  if (!thread.projectId) throw new Error('A build conversation has no project.')
  return thread.projectId
}
/** Part of the page that is no longer the sample. */
function written({ templateVersion: version }: ProjectDetail, content: PageContent): number {
  if (!version?.manifest.sections.length) return 1
  const { sections, slots } = version.manifest
  const changed = new Set(difference(version, version.sample, content).changed)
  const todo = sections.filter((section) => slots.some((d) => d.section === section.key))
  return todo.length ? todo.filter((section) => changed.has(section.label)).length / todo.length : 1
}

export function createBuildProfile(s: Services): RunProfile {
  /** How far each run is. It never goes back, also not in the repair turn. */
  const reached = new Map<Id, number>()
  /** Runs in their repair turn. */
  const repairing = new Set<Id>()
  const progress = (scope: RunScope, value: number, label: string, section: RunProgress['section'] = null) => {
    const next = Math.max(value, reached.get(scope.run.id) ?? 0)
    reached.set(scope.run.id, next)
    scope.progress({ value: next, label, section })
  }

  function tools(projectId: Id, request: string): AnyTool[] {
    const get = (scope: RunScope) => getProject(s, scope.actor, projectId)
    return [
      defineTool({
        name: 'read_brief', effect: 'read', input: { part },
        description: 'The member’s request, the client’s answers and the pictures you can use.',
        label: () => 'Reading the brief',
        run: (args, scope) => {
          progress(scope, 0.04, 'Reading the brief')
          return readBrief(s, scope.actor, get(scope), args.part)
        },
      }),
      defineTool({
        name: 'read_page', effect: 'read', input: { part },
        description: 'The page’s revision and every slot with its type, limits, sample and current value, the sections and the theme.',
        label: () => 'Reading the page',
        run: (args, scope) => {
          progress(scope, scope.run.kind === 'build' ? 0.1 : 0.2, 'Reading the page')
          return readPage(get(scope), args.part)
        },
      }),
      defineTool({
        name: 'write_page', effect: 'write', input: { rev: rev.describe('The page’s current revision'), ...changeInput },
        description: 'Saves changes to the page. Send only what changes. Either everything is saved or nothing, with a list of what is wrong.',
        label: () => 'Writing the page',
        target: (_args, scope) => projectRef(get(scope)),
        confirm: (args, scope) => ({ title: `Edit “${get(scope).name}”?`, confirmLabel: 'Make the change', details: rows(changeDetails(versionOf(get(scope)), get(scope).content, args)) }),
        run: async ({ rev: base, ...change }, scope) => {
          const first = scope.run.kind === 'build'
          const { diff, ...result } = writePage(s, scope, {
            projectId, rev: base, change,
            kind: first ? 'build' : 'request',
            summary: (d) => (first ? d.changed.join(', ') : request),
            writing: (d, next) => progress(scope, first ? 0.15 + 0.65 * written(get(scope), next) : 0.6, `${first ? 'Writing' : 'Updating'} ${lowerList(d.changed) || 'the page'}`, d.section),
          })
          const detail = diff?.changed.length ? `${lowerList(diff.changed)}, ${result.detail}` : result.detail
          if (!repairing.has(scope.run.id)) return { ...result, detail }
          // Nothing looks at the page between this turn and the end of the run, so each change is looked at here.
          return { content: [...result.content, ...(await checkPage(s, scope.actor, projectId)).content], detail }
        },
      }),
      defineTool({
        name: 'check_page', effect: 'read', input: {},
        description: 'Checks the saved page on mobile and desktop: sample text left, broken pictures, content wider than the screen.',
        label: () => 'Checking the page',
        run: (_args, scope) => {
          progress(scope, 0.85, 'Checking mobile and desktop')
          return checkPage(s, scope.actor, projectId)
        },
      }),
      defineTool({
        name: 'view_page', effect: 'read', input: { screen: z.enum(['mobile', 'desktop']), part },
        description: 'Screenshots of the saved page.',
        label: () => 'Looking at the page',
        run: (args, scope) => {
          progress(scope, 0.85, 'Looking at the page')
          return viewProject(s, scope.actor, projectId, args.screen, args.part)
        },
      }),
      defineTool({
        name: 'view_image', effect: 'read', input: { src: z.string().max(200).describe('/media/… from the brief or the page') },
        description: 'Shows one of this project’s pictures.',
        label: () => 'Looking at a picture',
        run: (args, scope) => {
          if (!projectImages(s, scope.actor, get(scope)).has(args.src)) throw new ToolError('This picture isn’t in the brief or on the page.')
          return viewImage(s, args.src)
        },
      }),
    ]
  }

  const revisionsOf = (runId: Id, projectId: Id) =>
    s.db.all<{ rev: number; content: string; template_version_id: Id }>('SELECT rev, content, template_version_id FROM project_revisions WHERE run_id = ? AND project_id = ? ORDER BY rev', runId, projectId)

  /** One entry for everything this run saved, which the chat offers to view and undo. */
  function revisionPart(runId: Id, projectId: Id): MessagePart[] {
    const saved = revisionsOf(runId, projectId)
    const [first, last] = [saved[0], saved.at(-1)]
    const version = last && s.templates.findVersion(last.template_version_id)
    if (!first || !version) return []
    const before = s.db.one<{ content: string }>('SELECT content FROM project_revisions WHERE project_id = ? AND rev = ?', projectId, first.rev - 1)
    const after = JSON.parse(last.content) as PageContent
    const { changed } = difference(version, before ? (JSON.parse(before.content) as PageContent) : version.sample, after)
    // Sections that were left out of a first version aren't news.
    const leftOut = before ? [] : version.manifest.sections.filter((section) => after.hiddenSections.includes(section.key)).map((section) => section.label)
    return [{ type: 'revision', rev: last.rev, changed: changed.filter((name) => !leftOut.includes(name)) }]
  }

  return {
    setup(scope, { text, refs, history }) {
      const projectId = projectOf(scope.thread)
      const project = getProject(s, scope.actor, projectId)
      versionOf(project)
      // What the member wrote, also when this run continues an earlier one.
      const last = s.threads.snapshot(scope.actor, scope.thread.id).messages.findLast((m) => m.role === 'user')
      const request = shorten(last?.parts.map((p) => (p.type === 'text' ? p.text : '')).join(' ') ?? text, 80)
      const figma = figmaTools(s, scope)
      return { system: BUILD_SYSTEM + figma.rules, prompt: buildPrompt({ kind: scope.run.kind, name: project.name, checks: project.checks, rev: project.rev, text, refs, history }), tools: [...tools(projectId, request), ...figma.tools], webSearch: false }
    },

    async review(scope) {
      const projectId = projectOf(scope.thread)
      const first = scope.run.kind === 'build'
      if (first && getProject(s, scope.actor, projectId).content === null) {
        repairing.add(scope.run.id)
        return NOTHING_WRITTEN
      }
      // An answer to a question changes nothing, so older problems aren't its business.
      if (!first && revisionsOf(scope.run.id, projectId).length === 0) return null
      progress(scope, 0.92, 'Checking mobile and desktop')
      try {
        await s.previews.ensureChecked(projectId)
      } catch (err) {
        // Without a browser, or while a member keeps editing, the content's own checks decide. Publishing checks again.
        if (!(err instanceof ApiError) || (err.code !== 'network' && err.code !== 'conflict')) throw err
      }
      const errors = getProject(s, scope.actor, projectId).checks.filter((c) => c.severity === 'error' && c.id !== INTERRUPTED)
      progress(scope, 0.96, errors.length ? 'Fixing what the checks found' : 'Finishing')
      if (errors.length === 0) return null
      repairing.add(scope.run.id)
      return repairPrompt(errors)
    },

    settled(scope, outcome) {
      const projectId = projectOf(scope.thread)
      reached.delete(scope.run.id)
      repairing.delete(scope.run.id)
      s.projects.settle(projectId, outcome)
      return revisionPart(scope.run.id, projectId)
    },
    /** A project that stays `building` can't be edited, built or continued. It is the projects service that failed, so this doesn't ask it. */
    unsettled: (scope) => void s.db.run("UPDATE projects SET status = 'needs_attention' WHERE id = ? AND status = 'building'", projectOf(scope.thread)),
  }
}
