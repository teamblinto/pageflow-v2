import { ApiError, type AssetRef, type ChangeEvent, type ConfirmationPart, type FieldType, type FormSchema, type Id, type Visibility } from '@pageflow/shared'
import type { Db } from './db'
import { planEdit } from './aiEdit'
import { addShareLink, applyLink, getForm, getProject, linkView, listForms, listProjects, listSubmissions, listTemplates, moveToTrash, nowIso, PAGE_HOSTS, publish, suggestSlug, uid, unpublish, versionFor, writeContent } from './services'

type Step =
  | { type: 'say'; text: string | (() => string) }
  | { type: 'tool'; label: string; detail: string; ms?: number; target?: AssetRef | null; change?: (db: Db) => string | void; events?: ChangeEvent[] }
  | { type: 'confirm'; confirmation: Pick<ConfirmationPart, 'kind' | 'title' | 'confirmLabel' | 'target' | 'details'> }
export interface ChatPlan {
  steps: Step[]
}

const say = (text: string | (() => string)): Step => ({ type: 'say', text })
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const visibilityText = (v: Visibility) => (v === 'public' ? 'Public, anyone can open it' : 'Private, members and share links')

/** Finds an asset by @-mention first, then by name. */
function findTarget(db: Db, refs: AssetRef[], text: string, kind: AssetRef['kind']): { ref: AssetRef | null; mentioned: boolean } {
  const mentioned = refs.find((r) => r.kind === kind)
  if (mentioned) return { ref: mentioned, mentioned: true }
  const pool =
    kind === 'project' ? listProjects(db).map((p) => ({ id: p.id, label: p.name })) : kind === 'form' ? listForms(db).map((f) => ({ id: f.id, label: f.title })) : listTemplates(db).map((t) => ({ id: t.id, label: t.name }))
  // Longest first, so “Ledgerly launch page” wins over “Ledgerly”.
  const hit = pool.sort((a, b) => b.label.length - a.label.length).find((p) => text.toLowerCase().includes(p.label.toLowerCase()))
  return { ref: hit ? { kind, ...hit } : null, mentioned: false }
}

function newForm(topic: string): FormSchema {
  const f = (type: FieldType, label: string, required = true, options?: string[]) => ({ id: uid('q'), type, label, help: '', required, ...(options ? { options } : {}) })
  const name = topic.replace(/^(a|an|the)\s+/i, '').replace(/[.?!]$/, '')
  return {
    title: `${name.charAt(0).toUpperCase()}${name.slice(1)} brief`,
    description: 'A few questions so we can start with the right information.',
    submitLabel: 'Send',
    thanksMessage: 'Thanks. We’ll be in touch soon.',
    fields: [
      f('short_text', 'Business name'),
      f('long_text', 'What do you do?'),
      f('short_text', 'Who is it for?'),
      f('short_text', 'Main message or offer'),
      f('long_text', 'Services or benefits'),
      f('short_text', 'Button text'),
      f('url', 'Where should the button link to?'),
      f('email', 'Public email address'),
      f('date', 'When do you need it?', false),
    ],
  }
}

/** Assets in scope: those mentioned now, else one named in the text, else those from earlier messages. */
function scope(db: Db, text: string, refs: AssetRef[], earlier: AssetRef[]): AssetRef[] {
  if (refs.length) return refs
  const named = (['project', 'form', 'template'] as const).map((kind) => findTarget(db, [], text, kind).ref).find(Boolean)
  return named ? earlier.filter((r) => r.id === named.id) : earlier
}

export function planChat(db: Db, input: { text: string; refs: AssetRef[]; earlier: AssetRef[]; userId: Id }): ChatPlan {
  const { text, userId } = input
  const refs = scope(db, text, input.refs, input.earlier)
  const ask = text.toLowerCase()
  const project = findTarget(db, refs, text, 'project')
  const form = findTarget(db, refs, text, 'form')
  const template = findTarget(db, refs, text, 'template')

  if (/\b(delete|trash|get rid of)\b/.test(ask)) {
    const ref = project.ref ?? form.ref ?? template.ref
    if (!ref) return { steps: [say('Which one? Type @ and pick a project, form or template.')] }
    const details = [{ label: 'Moves to', value: 'Trash, kept for 30 days' }]
    if (ref.kind === 'project' && linkView(db, ref.id)?.live) details.push({ label: 'Live page', value: 'Goes offline immediately' })
    if (ref.kind === 'form') details.push({ label: 'Responses', value: `${listSubmissions(db, ref.id).length}, kept with the form` })
    return { steps: [say(`I can delete **${ref.label}**. Please confirm.`), { type: 'confirm', confirmation: { kind: 'destructive', title: `Delete the ${ref.kind} “${ref.label}”?`, confirmLabel: `Delete ${ref.kind}`, target: ref, details } }] }
  }
  if (/\bclose\b/.test(ask) && form.ref) {
    const row = getForm(db, form.ref.id)
    if (row.status !== 'open') return { steps: [say(`**${form.ref.label}** isn’t open, so there’s nothing to close.`)] }
    return { steps: [{ type: 'confirm', confirmation: { kind: 'destructive', title: `Close “${form.ref.label}”?`, confirmLabel: 'Close form', target: form.ref, details: [{ label: 'New visitors', value: 'See that the form is closed' }, { label: 'Responses', value: 'Stay where they are' }] } }] }
  }
  if (/\bunpublish|take .*(offline|down)\b/.test(ask)) {
    if (!project.ref) return { steps: [say('Which project? Type @ to pick one.')] }
    const link = linkView(db, project.ref.id)
    if (!link?.live) return { steps: [say(`**${project.ref.label}** isn’t published.`)] }
    return { steps: [{ type: 'confirm', confirmation: { kind: 'publish', title: `Unpublish “${project.ref.label}”?`, confirmLabel: 'Unpublish', target: project.ref, details: [{ label: 'Link', value: link.displayUrl }, { label: 'Visitors', value: 'See “page not available”' }] } }] }
  }
  if (/\bshare( a)? link|share .*client/.test(ask)) {
    if (!project.ref) return { steps: [say('Which project? Type @ to pick one.')] }
    const link = linkView(db, project.ref.id)
    if (!link?.live) return { steps: [say(`Publish **${project.ref.label}** first. Share links open a published private page.`)] }
    if (link.visibility === 'public') return { steps: [say(`**${project.ref.label}** is public, so anyone can open ${link.displayUrl} without a share link.`)] }
    return { steps: [{ type: 'confirm', confirmation: { kind: 'publish', title: `Create a share link for “${project.ref.label}”?`, confirmLabel: 'Create link', target: project.ref, details: [{ label: 'Opens', value: link.displayUrl }, { label: 'Expires', value: `In ${db.workspace.shareLinkDays} days` }] } }] }
  }
  if (/\b(publish|go live|make .*(public|private))\b/.test(ask)) {
    if (!project.ref) return { steps: [say('Which project? Type @ to pick one.')] }
    const row = getProject(db, project.ref.id)
    const link = linkView(db, row.id)
    const visibility: Visibility = /\bpublic(ly)?\b/.test(ask) ? 'public' : /\bprivate(ly)?\b/.test(ask) ? 'private' : (link?.visibility ?? 'private')
    const check: Step = { type: 'tool', label: 'Checked the project', detail: row.name, target: project.ref }
    if (row.status !== 'ready') return { steps: [check, say(`**${row.name}** can’t be published yet. ${row.status === 'draft' ? 'It hasn’t been built.' : row.status === 'building' ? 'It’s still building.' : `${plural(row.checks.filter((c) => c.severity === 'error').length, 'page check')} failed.`}`)] }
    const details = [
      { label: 'Link', value: `${PAGE_HOSTS[visibility]}/${link?.slug ?? suggestSlug(db, row)}` },
      { label: 'Visibility', value: visibilityText(visibility) },
      { label: 'Version', value: `Revision ${row.rev}` },
    ]
    return { steps: [check, { type: 'confirm', confirmation: { kind: 'publish', title: `Publish “${row.name}”?`, confirmLabel: 'Publish', target: project.ref, details } }] }
  }
  if (/\b(create|make|draft|write|build)\b.*\bform\b/.test(ask)) {
    const topic = /\b(?:for|about)\s+(.+)$/is.exec(text)?.[1] ?? 'New client'
    const schema = newForm(topic)
    const id = uid('form')
    const ref: AssetRef = { kind: 'form', id, label: schema.title }
    return {
      steps: [
        {
          type: 'tool', label: 'Created a form', detail: schema.title, ms: 1200, target: ref, events: [{ topic: 'forms', id }],
          change: (d) => void d.forms.push({ id, publicId: `${id.slice(5, 13)}`, status: 'draft', draft: schema, liveVersionId: null, rev: 1, updatedAt: nowIso(), createdBy: userId, deletedAt: null, deletedBy: null }),
        },
        say(`**${schema.title}** is ready as a draft with ${schema.fields.length} questions. Check the wording, then open it to get a link for your client.`),
      ],
    }
  }
  if (project.ref && /\b(headline|title|button|colou?r|hide|shorter|change|update|rewrite|show)\b/.test(ask)) {
    const row = getProject(db, project.ref.id)
    const version = versionFor(db, row)
    if (!version || !row.content) return { steps: [say(`**${row.name}** hasn’t been built yet.`)] }
    const plan = planEdit(version.manifest, row.content, text.replace(`@${project.ref.label}`, '').trim())
    const readStep: Step = { type: 'tool', label: 'Read the project', detail: row.name, target: project.ref }
    const content = plan.content
    if (!content) return { steps: [readStep, say(plan.reply)] }
    if (!project.mentioned)
      return { steps: [readStep, say(`I found **${row.name}** by name. Mention it with @ next time and I’ll edit it directly.`), { type: 'confirm', confirmation: { kind: 'write', title: `Edit “${row.name}”?`, confirmLabel: 'Make the change', target: project.ref, details: [{ label: 'Request', value: text }, { label: 'Changes', value: plan.changed.join(', ') }] } }] }
    return {
      steps: [
        readStep,
        { type: 'tool', label: 'Updated the project', detail: plan.changed.join(', '), ms: 900, target: project.ref, events: [{ topic: 'projects', id: row.id }], change: (d) => writeContent(d, getProject(d, row.id), { content, summary: text.slice(0, 80), kind: 'request', author: { type: 'user', userId } }) },
        say(`${plan.reply} The published page stays as it was until you publish the changes.`),
      ],
    }
  }
  const submission = refs.find((r) => r.kind === 'submission')
  if (submission) {
    const row = db.submissions.find((s) => s.id === submission.id)
    const answers = row ? Object.values(row.answers).filter((v): v is string => typeof v === 'string' && v.length > 0) : []
    return { steps: [{ type: 'tool', label: 'Read a response', detail: submission.label, target: submission }, say(`**${submission.label}** answered ${plural(answers.length, 'question')}. In their words:\n\n${answers.slice(1, 4).map((a) => `- ${a.split('\n')[0] ?? ''}`).join('\n')}`)] }
  }
  if (form.ref || /\b(response|brief|submission|answer)/.test(ask)) {
    const ref = form.ref ?? { kind: 'form' as const, id: 'form_brief', label: listForms(db)[0]?.title ?? 'form' }
    const target = listForms(db).find((f) => f.id === ref.id) ?? listForms(db)[0]
    if (!target) return { steps: [say('There are no forms yet.')] }
    const rows = listSubmissions(db, target.id)
    return {
      steps: [
        { type: 'tool', label: 'Read form responses', detail: target.title, target: { kind: 'form', id: target.id, label: target.title } },
        say(rows.length ? `**${target.title}** has ${plural(rows.length, 'response')}. The latest:\n\n${rows.slice(0, 5).map((r) => `- **${r.label}**${r.usedByProjectIds.length ? '' : ', not used in a project yet'}`).join('\n')}` : `**${target.title}** has no responses yet.`),
      ],
    }
  }
  if (project.ref) {
    const row = listProjects(db).find((p) => p.id === project.ref?.id)
    const state = row?.publication ? `published and ${row.publication.state}${row.publication.hasChanges ? ', with unpublished changes' : ''}` : 'not published'
    return { steps: [{ type: 'tool', label: 'Read the project', detail: project.ref.label, target: project.ref }, say(`**${project.ref.label}** is ${row?.status.replace('_', ' ') ?? 'unavailable'} and ${state}. It uses the ${row?.templateName ?? 'selected'} template.`)] }
  }
  const projects = listProjects(db)
  const waiting = projects.filter((p) => p.status === 'draft' || p.status === 'needs_attention')
  const unused = listForms(db).flatMap((f) => listSubmissions(db, f.id)).filter((s) => s.usedByProjectIds.length === 0)
  return {
    steps: [
      { type: 'tool', label: 'Looked through the workspace', detail: `${plural(projects.length, 'project')}, ${plural(listForms(db).length, 'form')}, ${plural(listTemplates(db).length, 'template')}` },
      say(
        `Here’s where things stand.\n\n${[
          waiting.length ? `- **${plural(waiting.length, 'project')} waiting for someone:** ${waiting.map((p) => p.name).join(', ')}` : '',
          unused.length ? `- **${plural(unused.length, 'response')} without a project:** ${unused.map((s) => s.label).join(', ')}` : '',
          `- **${plural(projects.filter((p) => p.publication).length, 'page')} live**`,
        ].filter(Boolean).join('\n')}\n\nMention something with @ to work on it. I can edit projects, create forms, and publish once you confirm.`,
      ),
    ],
  }
}

/** Runs after approval, against fresh data. */
export function runConfirmed(db: Db, part: ConfirmationPart, userId: Id): ChatPlan {
  const { target, confirmLabel } = part
  const value = (label: string) => part.details.find((d) => d.label === label)?.value ?? ''
  const events = (topic: ChangeEvent['topic']): ChangeEvent[] => [{ topic, id: target.id }, { topic: 'projects', id: target.id }, { topic: 'trash', id: null }]
  const step = (label: string, topic: ChangeEvent['topic'], change: (db: Db) => string | void, text: string | (() => string)): ChatPlan => ({ steps: [{ type: 'tool', label, detail: target.label, ms: 800, target, change, events: events(topic) }, say(text)] })

  if (confirmLabel.startsWith('Delete')) {
    const kind = target.kind
    if (kind === 'submission') throw new ApiError('forbidden', 'Responses can only be deleted by the owner.')
    return step(`Deleted the ${kind}`, `${kind}s`, (d) => moveToTrash(d, kind, target.id, userId), `**${target.label}** is in the trash. You can restore it for 30 days under Settings, Workspace.`)
  }
  if (confirmLabel === 'Close form') return step('Closed the form', 'forms', (d) => void (getForm(d, target.id).status = 'closed'), `**${target.label}** is closed. You can open it again at any time.`)
  if (confirmLabel === 'Unpublish') return step('Unpublished the page', 'publishing', (d) => unpublish(d, target.id), `**${target.label}** is offline. Its link stays reserved for this project.`)
  if (confirmLabel === 'Create link') {
    let url = ''
    // The link only exists once the tool has run, so the sentence is built late.
    return step(
      'Created a share link',
      'publishing',
      (d) => void (url = addShareLink(d, target.id, { label: 'From chat', days: d.workspace.shareLinkDays }, userId).url),
      () => `Here’s the link. I can only show it once, so copy it now:\n\n${url}`,
    )
  }
  if (confirmLabel === 'Publish') {
    const visibility: Visibility = value('Visibility').startsWith('Public') ? 'public' : 'private'
    const slug = value('Link').split('/').at(-1) ?? ''
    return step('Published the page', 'publishing', (d) => {
      const existing = d.pageLinks.find((l) => l.projectId === target.id)
      publish(d, target.id, { slug, visibility, noindex: existing?.noindex ?? visibility === 'private' }, userId)
      applyLink(d, target.id, { visibility })
    }, `**${target.label}** is live at ${value('Link')}.`)
  }
  const row = getProject(db, target.id)
  const version = versionFor(db, row)
  const plan = version && row.content ? planEdit(version.manifest, row.content, value('Request')) : null
  const content = plan?.content
  if (!content) return { steps: [say('The project changed in the meantime, so I left it alone. Ask me again if you still want this.')] }
  return step('Updated the project', 'projects', (d) => writeContent(d, getProject(d, target.id), { content, summary: value('Request').slice(0, 80), kind: 'request', author: { type: 'user', userId } }), plan.reply)
}
