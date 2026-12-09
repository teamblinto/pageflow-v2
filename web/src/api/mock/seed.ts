import { readTemplate, renderPage, slotText, type Answers, type BriefAnswer, type FormSchema, type Message, type TemplateVersion } from '@pageflow/shared'
import { PAGE_HOSTS } from './services'
import { SCHEMA, type Db, type FormRow, type SubmissionRow, type TemplateRow } from './db'
import { checkPage, composeAll } from './compose'
import { brandForm, briefAnswers, briefForm, DEFAULT_PROMPT, eventAnswers, eventForm, testimonialForm } from './seedData'
import { sampleTemplates } from './templates'

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** Copies a client's answers into the editable brief of a project. */
export const answersToBrief = (schema: FormSchema, answers: Answers): BriefAnswer[] =>
  schema.fields
    .filter((f) => f.type !== 'section')
    .map((f) => {
      const value = answers[f.id]
      const text = Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v : v.name)).join(', ') : (value ?? '')
      return { id: f.id, label: f.label, value: text }
    })
    .filter((a) => a.value !== '')

interface SeedProject {
  id: string
  name: string
  client: string
  formId: string
  template: string
  ago: number
  by: string
  slug?: string
  visibility?: 'public' | 'private'
  /** Published first, edited afterwards. */
  edited?: boolean
  variables?: Record<string, string>
  refine?: { ask: string; reply: string; slot: string; value: string }
}

export function createSeed(now = Date.now()): Db {
  const at = (ago: number) => new Date(now - ago).toISOString()
  const ahead = (ms: number) => new Date(now + ms).toISOString()
  const kept = { deletedAt: null, deletedBy: null }

  const templateVersions: TemplateVersion[] = []
  const templates: TemplateRow[] = sampleTemplates.map((sample, i) => {
    const { manifest, sample: content } = readTemplate(sample.files['index.html'])
    const createdAt = at((40 - i * 6) * DAY)
    const createdBy = i % 2 ? 'u_theo' : 'u_maya'
    const id = `tpl_${sample.slug}`
    const base = { templateId: id, files: sample.files, manifest, sample: content, createdBy, projectId: null }
    if (i === 0) {
      // The first template has history: version 1 had no questions section.
      const html = sample.files['index.html'].replace(/\s*<section class="faq[\s\S]*?<\/section>/, '')
      const old = readTemplate(html)
      templateVersions.push(
        { ...base, id: `tv_${sample.slug}_2`, number: 2, notes: 'Added an optional questions section.', createdAt: at(12 * DAY) },
        { ...base, id: `tv_${sample.slug}_1`, number: 1, notes: 'First version.', files: { ...sample.files, 'index.html': html }, manifest: old.manifest, sample: old.sample, createdAt },
      )
    } else {
      templateVersions.push({ ...base, id: `tv_${sample.slug}_1`, number: 1, notes: 'First version.', createdAt })
    }
    return { id, name: sample.name, description: sample.description, category: sample.category, draft: null, draftRev: 0, updatedAt: i === 0 ? at(12 * DAY) : createdAt, createdBy, ...kept }
  })
  const versionOf = (slug: string) => (templateVersions.find((v) => v.templateId === `tpl_${slug}`) ?? templateVersions[0]) as TemplateVersion

  const formVersions: Db['formVersions'] = []
  const forms: FormRow[] = []
  const addForm = (id: string, publicId: string, schema: FormSchema, status: FormRow['status'], ago: number, createdBy: string) => {
    const live = status === 'draft' ? null : `fv_${id}_1`
    if (live) formVersions.push({ id: live, formId: id, number: 1, schema, createdAt: at(ago + DAY), createdBy })
    forms.push({ id, publicId, status, draft: structuredClone(schema), liveVersionId: live, rev: 1, updatedAt: at(ago), createdBy, ...kept })
  }
  addForm('form_brief', 'landing-brief-7k2m', briefForm, 'open', 20 * DAY, 'u_maya')
  addForm('form_event', 'event-brief-q9xd', eventForm, 'open', 9 * DAY, 'u_theo')
  addForm('form_testimonial', 'testimonial-b4tn', testimonialForm, 'draft', 2 * DAY, 'u_priya')
  addForm('form_brand', 'brand-2025-z1hc', brandForm, 'closed', 160 * DAY, 'u_maya')

  const submissions: SubmissionRow[] = []
  const addSubmission = (id: string, formId: string, answers: Answers, ago: number) =>
    submissions.push({ id: `sub_${id}`, formId, formVersionId: `fv_${formId}_1`, answers, createdAt: at(ago) })
  addSubmission('brightwell', 'form_brief', briefAnswers.brightwell, 3 * HOUR)
  addSubmission('wren', 'form_brief', briefAnswers.wren, 2 * DAY)
  addSubmission('solene', 'form_brief', briefAnswers.solene, 5 * DAY)
  addSubmission('ledgerly', 'form_brief', briefAnswers.ledgerly, 8 * DAY)
  addSubmission('harbour', 'form_brief', briefAnswers.harbour, 13 * DAY)
  addSubmission('northline', 'form_brief', briefAnswers.northline, 17 * DAY)
  addSubmission('plainday', 'form_event', eventAnswers.plainday, 4 * DAY)
  addSubmission('openstudio', 'form_event', eventAnswers.openstudio, 6 * DAY)
  addSubmission('oldbrand', 'form_brand', { name: 'Tidewater Legal', what: 'A small firm for maritime and property law.', words: 'Calm, exact, local' }, 170 * DAY)

  const person = { password: 'pageflow', hasPassword: true, removedAt: null }
  const db: Db = {
    schema: SCHEMA,
    users: [
      { id: 'u_maya', name: 'Maya Lindqvist', email: 'maya@fieldnote.example', role: 'owner', joinedAt: at(210 * DAY), lastActiveAt: at(0), ...person },
      { id: 'u_theo', name: 'Theo Adeyemi', email: 'theo@fieldnote.example', role: 'member', joinedAt: at(180 * DAY), lastActiveAt: at(2 * HOUR), ...person },
      { id: 'u_priya', name: 'Priya Nair', email: 'priya@fieldnote.example', role: 'member', joinedAt: at(64 * DAY), lastActiveAt: at(DAY), ...person },
      { id: 'u_jonas', name: 'Jonas Weber', email: 'jonas@fieldnote.example', role: 'member', joinedAt: at(21 * DAY), lastActiveAt: at(6 * DAY), password: '', hasPassword: false, removedAt: null },
    ],
    invites: [
      { id: 'inv_1', email: 'sofia@fieldnote.example', invitedBy: 'u_maya', createdAt: at(DAY), expiresAt: ahead(6 * DAY), status: 'pending', token: 'welcome-sofia' },
      { id: 'inv_2', email: 'contractor@longdomainforstudiopartners.example', invitedBy: 'u_maya', createdAt: at(12 * DAY), expiresAt: at(5 * DAY), status: 'expired', token: 'expired-invite' },
    ],
    resets: [{ token: 'reset-maya', email: 'maya@fieldnote.example', expiresAt: ahead(365 * DAY) }],
    workspace: { name: 'Fieldnote Studio', defaultPrompt: DEFAULT_PROMPT, membersCanUseAi: true, shareLinkDays: 7, pageHosts: PAGE_HOSTS },
    connections: [
      { provider: 'claude', status: 'connected', account: 'maya@fieldnote.example', plan: 'Claude Max', connectedAt: at(30 * DAY), resetsAt: null },
      { provider: 'codex', status: 'disconnected', account: null, plan: null, connectedAt: null, resetsAt: null },
    ],
    reauthUntil: 0,
    forms,
    formVersions,
    submissions,
    templates,
    templateVersions,
    projects: [],
    revisions: [],
    publications: [],
    pageLinks: [],
    threads: [],
    messages: [],
    runs: [],
  }

  const addProject = (p: SeedProject) => {
    const tv = versionOf(p.template)
    const schema = formVersions.find((v) => v.formId === p.formId)?.schema ?? briefForm
    const answers = answersToBrief(schema, submissions.find((s) => s.id === `sub_${p.client}`)?.answers ?? {})
    const built = composeAll(tv.manifest, tv.sample, answers)
    for (const [name, value] of Object.entries(p.variables ?? {}))
      if (tv.manifest.variables.some((v) => v.name === name && v.options.includes(value))) built.variables[name] = value
    const refine = p.refine
    const final = refine ? { ...built, slots: { ...built.slots, [refine.slot]: refine.value } } : built
    const rev = refine ? 2 : 1
    const checks = checkPage(tv.manifest, tv.sample, final)
    const incomplete = checks.some((c) => c.severity === 'error')
    const threadId = `th_${p.id}`
    const ai = (n: number) => ({ type: 'ai' as const, runId: `run_${p.id}_${n}`, userId: p.by })

    db.projects.push({
      id: p.id,
      name: p.name,
      status: incomplete ? 'needs_attention' : 'ready',
      step: 'review',
      brief: { prompt: DEFAULT_PROMPT, formId: p.formId, submissionId: `sub_${p.client}`, answers },
      templateVersionId: tv.id,
      content: final,
      rev,
      checks,
      buildThreadId: threadId,
      createdAt: at(p.ago + HOUR),
      updatedAt: at(p.ago),
      updatedBy: p.by,
      ...kept,
    })
    const live = p.slug ? (p.edited ? 1 : rev) : 0
    const revision = { projectId: p.id, templateVersionId: tv.id }
    db.revisions.push({ ...revision, rev: 1, content: built, summary: 'First build', kind: 'build', author: ai(1), createdAt: at(p.ago + HOUR), published: live === 1 })
    if (refine) db.revisions.push({ ...revision, rev: 2, content: final, summary: refine.ask, kind: 'request', author: ai(2), createdAt: at(p.ago), published: live === 2 })

    const visible = tv.manifest.sections.filter((s) => !built.hiddenSections.includes(s.key)).map((s) => s.label)
    const message = (n: number, role: Message['role'], parts: Message['parts'], ago: number): Message => ({
      id: `msg_${p.id}_${n}`,
      threadId,
      role,
      authorId: role === 'user' ? p.by : null,
      refs: [],
      parts,
      createdAt: at(ago),
      runId: role === 'assistant' ? `run_${p.id}_${n / 2}` : null,
    })
    const tool = (n: number, label: string, detail: string) => ({ type: 'tool' as const, id: `t_${p.id}_${n}`, label, detail, status: 'done' as const, target: null })
    db.threads.push({ id: threadId, kind: 'build', title: p.name, projectId: p.id, ownerId: p.by, updatedAt: at(p.ago) })
    db.messages.push(
      message(1, 'user', [{ type: 'text', text: DEFAULT_PROMPT }], p.ago + HOUR),
      message(
        2,
        'assistant',
        [
          tool(1, 'Read the brief', `${answers.length} answers`),
          tool(2, 'Read the template', `${templates.find((t) => t.id === tv.templateId)?.name ?? 'Template'}, version ${tv.number}`),
          tool(3, 'Wrote the page', `${visible.length} sections`),
          tool(4, 'Checked the page', 'Mobile and desktop'),
          {
            type: 'text',
            text: incomplete
              ? 'The page is built, but a few places still show sample content because the brief doesn’t cover them. Send me the details, or edit them under Content.'
              : 'The page is ready. Every line comes from the client’s answers, so check names, prices and links before you publish.',
          },
          { type: 'revision', rev: 1, changed: visible },
        ],
        p.ago + HOUR - 60_000,
      ),
    )
    if (refine)
      db.messages.push(
        message(3, 'user', [{ type: 'text', text: refine.ask }], p.ago + 60_000),
        message(4, 'assistant', [{ type: 'text', text: refine.reply }, { type: 'revision', rev: 2, changed: ['Hero'] }], p.ago),
      )
    if (p.slug) {
      const content = live === 1 ? built : final
      db.pageLinks.push({ projectId: p.id, slug: p.slug, oldSlugs: [], visibility: p.visibility ?? 'private', noindex: p.visibility !== 'public', shareLinks: [] })
      db.publications.push({
        id: `pub_${p.id}_1`,
        projectId: p.id,
        rev: live,
        createdAt: at(p.ago + HOUR / 2),
        createdBy: p.by,
        live: true,
        title: slotText(content.slots['meta.title']) || p.name,
        html: renderPage(tv.files, content),
      })
    }
  }

  addProject({
    id: 'prj_harbour',
    name: 'Harbour & Oak',
    client: 'harbour',
    formId: 'form_brief',
    template: 'studio',
    ago: 5 * HOUR,
    by: 'u_maya',
    slug: 'harbour-and-oak',
    visibility: 'private',
    edited: true,
    refine: {
      ask: 'Make the headline shorter',
      reply: 'The headline is now “Kitchens built once”. The text below it already explains the rest.',
      slot: 'hero.title',
      value: 'Kitchens built once',
    },
  })
  addProject({ id: 'prj_ledgerly', name: 'Ledgerly launch page', client: 'ledgerly', formId: 'form_brief', template: 'launch', ago: 1.2 * DAY, by: 'u_theo', slug: 'ledgerly', visibility: 'public' })
  addProject({ id: 'prj_northline', name: 'Northline Physio', client: 'northline', formId: 'form_brief', template: 'clinic', ago: 3 * DAY, by: 'u_maya', slug: 'northline-physio', visibility: 'public' })
  addProject({ id: 'prj_plainday', name: 'Plain Day 2027', client: 'plainday', formId: 'form_event', template: 'launch', ago: 3.5 * DAY, by: 'u_priya' })
  addProject({ id: 'prj_solene', name: 'Studio Solène', client: 'solene', formId: 'form_brief', template: 'clinic', ago: 4.4 * DAY, by: 'u_priya', variables: { '--brand': '#7a3b2e', '--corner': '24px' } })

  db.pageLinks
    .find((l) => l.projectId === 'prj_harbour')
    ?.shareLinks.push(
      { id: 'sh_1', label: 'Client review', createdAt: at(2 * DAY), createdBy: 'u_maya', expiresAt: ahead(5 * DAY), revokedAt: null, token: 'review-harbour' },
      { id: 'sh_2', label: 'Photographer', createdAt: at(10 * DAY), createdBy: 'u_theo', expiresAt: at(3 * DAY), revokedAt: null, token: 'old-harbour' },
    )

  // Someone left this one halfway through setup.
  db.projects.push({
    id: 'prj_wren',
    name: 'Wren Coffee',
    status: 'draft',
    step: 'template',
    brief: {
      prompt: 'Create a landing page for a coffee subscription. Keep it short and lead with freshness.',
      formId: 'form_brief',
      submissionId: 'sub_wren',
      answers: answersToBrief(briefForm, briefAnswers.wren),
    },
    templateVersionId: null,
    content: null,
    rev: 0,
    checks: [],
    buildThreadId: null,
    createdAt: at(1.6 * DAY),
    updatedAt: at(1.5 * DAY),
    updatedBy: 'u_maya',
    ...kept,
  })

  const addChat = (id: string, title: string, ago: number, ask: string, reply: string) => {
    const target = { kind: 'form' as const, id: 'form_brief', label: briefForm.title }
    db.threads.push({ id, kind: 'chat', title, projectId: null, ownerId: 'u_maya', updatedAt: at(ago) })
    db.messages.push(
      { id: `${id}_1`, threadId: id, role: 'user', authorId: 'u_maya', refs: [], parts: [{ type: 'text', text: ask }], createdAt: at(ago + 60_000), runId: null },
      {
        id: `${id}_2`,
        threadId: id,
        role: 'assistant',
        authorId: null,
        refs: [],
        parts: [{ type: 'tool', id: `${id}_t`, label: 'Read form responses', detail: briefForm.title, status: 'done', target }, { type: 'text', text: reply }],
        createdAt: at(ago),
        runId: null,
      },
    )
  }
  addChat(
    'th_chat_1',
    'What new clients ask for',
    6 * HOUR,
    'What do the latest briefs have in common?',
    'Six clients have answered the landing page brief. Three things repeat:\n\n- **One contact person.** Harbour & Oak and Ledgerly both promise it.\n- **Clear pricing.** Brightwell Solar leads with a fixed price, and Ledgerly with one price.\n- **Being small.** Studio Solène and Wren Coffee both sell small groups or batches.\n\nOptional questions get fewer answers. Wren Coffee skipped numbers, questions and the customer quote.',
  )
  addChat(
    'th_chat_2',
    'Shorter brief for repeat clients',
    3 * DAY,
    'Which questions could we drop for clients we already know?',
    'For a repeat client you already have the business name, story, contact details and tone. That leaves five questions: main message, benefits, how it works, button text and link.',
  )
  return db
}
