import { ApiError, type Answers, type FieldType, type FormField, type FormSchema, type Id, type PageContent } from '@pageflow/shared'
import type { Actor, RequestContext } from '../http/context'
import type { Services } from '../services'

/** Example work for a new workspace, made by the same services as real work. Every person and business in it is invented. */

const field = (id: string, type: FieldType, label: string, required = false, extra: Partial<FormField> = {}): FormField => ({ id, type, label, help: '', required, ...extra })
const FORM: FormSchema = {
  title: 'Landing page brief (demo)',
  description: 'Tell us about your business. Short answers are fine.',
  submitLabel: 'Send brief',
  thanksMessage: 'Thanks. We have everything we need to start.',
  fields: [
    field('name', 'short_text', 'Business name', true),
    field('what', 'long_text', 'What do you do?', true, { help: 'Two or three sentences, in the words you’d use with a customer.' }),
    field('who', 'short_text', 'Who is it for?', true),
    field('offer', 'short_text', 'Main message or offer', true),
    field('benefits', 'long_text', 'Services or benefits', true, { help: 'Three to six, one per line.' }),
    field('cta', 'short_text', 'Button text', true),
    field('link', 'url', 'Where should the button link to?', true, { placeholder: 'https://' }),
    field('email', 'email', 'Public email address', true),
    field('tone', 'choice', 'How should it sound?', false, { options: ['Warm and personal', 'Clear and expert', 'Bold and direct'] }),
  ],
}

interface Page {
  template: string
  content: PageContent
}
interface Example {
  key: string
  answers: Answers & { name: string }
  /** Null: a response that waits for someone to use it. */
  page: Page | null
}
const items = (first: string, second: string, ...rows: [string, string][]) => rows.map(([a, b]) => ({ [first]: a, [second]: b }))

const EXAMPLES: Example[] = [
  {
    key: 'fernhill',
    answers: {
      name: 'Fernhill Physio',
      what: 'We treat sports injuries, back pain and recovery after surgery. Every first visit includes a full assessment and a written plan.',
      who: 'Runners, desk workers and people recovering from surgery',
      offer: 'Move without thinking about it again',
      benefits: 'Sports injuries\nBack and neck pain\nRecovery after surgery',
      cta: 'Book a first visit',
      link: 'https://fernhill.example.com/book',
      email: 'hello@fernhill.example.com',
      tone: 'Warm and personal',
    },
    page: {
      template: 'Practice',
      content: {
        slots: {
          'meta.title': 'Fernhill Physio | Treatment with a plan',
          'meta.description': 'Physiotherapy for sports injuries, back pain and recovery after surgery, with a written plan from the first visit.',
          'brand.name': 'Fernhill Physio',
          'hero.eyebrow': 'For runners, desk workers and anyone recovering from surgery',
          'hero.title': 'Move without thinking about it again',
          'hero.text': 'Your first visit is a full assessment. You leave with the cause, a plan for the next weeks and exercises you can do at home.',
          'hero.cta.label': 'Book a first visit',
          'hero.cta.link': { href: 'https://fernhill.example.com/book' },
          'proof.items': items('value', 'label', ['45 min', 'for every first appointment'], ['2 days', 'usual wait for a visit'], ['3', 'physiotherapists who know your name']),
          'features.title': 'What we help with',
          'features.text': 'If yours isn’t here, call us. We’ll say honestly whether we’re the right people.',
          'features.items': items(
            'name',
            'body',
            ['Sports injuries', 'Hands-on treatment and a way back to training that fits your next race.'],
            ['Back and neck pain', 'We look for the cause and teach you the few exercises that matter.'],
            ['Recovery after surgery', 'A week-by-week plan, agreed with your surgeon.'],
          ),
          'steps.title': 'From first call to finished',
          'steps.items': items('name', 'body', ['Tell us what hurts', 'A short call, so you see the right person first time.'], ['Come in', 'Assessment and treatment in the same visit.'], ['Follow your plan', 'We change it as you get better.']),
          'testimonial.quote': 'I had stopped running for two years. Eight weeks after my first visit I ran ten kilometres and slept well.',
          'testimonial.author': 'Robin Sample',
          'testimonial.role': 'Invented for this demo',
          'faq.title': 'Good to know',
          'faq.items': items('question', 'answer', ['Is a referral needed?', 'No. You can book directly, and we write to your doctor if you’d like.'], ['What should I wear?', 'Something you can move in. There is a changing room.']),
          'cta.title': 'Tell us what hurts',
          'cta.text': 'Book online, or write to hello@fernhill.example.com and we’ll call you back.',
          'cta.label': 'Book a first visit',
          'cta.link': { href: 'https://fernhill.example.com/book' },
          'footer.text': 'Fernhill Physio, 1 Example Street. A fictional business.',
        },
        hiddenSections: [],
        variables: { '--brand': '#1f5c4d', '--corner': '10px' },
      },
    },
  },
  {
    key: 'tallybird',
    answers: {
      name: 'Tallybird',
      what: 'Tallybird reads your bank feed, matches receipts and prepares your tax return. An accountant checks it before it is filed.',
      who: 'Freelancers who would rather be working',
      offer: 'Your books, done by Friday',
      benefits: 'Receipts match themselves\nA real accountant\nTax set aside',
      cta: 'Start a free month',
      link: 'https://tallybird.example.com/start',
      email: 'team@tallybird.example.com',
      tone: 'Bold and direct',
    },
    page: {
      template: 'Launch',
      content: {
        slots: {
          'meta.title': 'Tallybird | Bookkeeping for freelancers',
          'meta.description': 'Tallybird matches receipts, sets tax aside and prepares your return. An accountant checks everything.',
          'brand.name': 'Tallybird',
          'hero.eyebrow': 'For freelancers who would rather be working',
          'hero.title': 'Your books, done by Friday',
          'hero.text': 'Forward a receipt and carry on. Tallybird finds the payment, sets the tax aside and hands your accountant a tidy quarter.',
          'hero.cta.label': 'Start a free month',
          'hero.cta.link': { href: 'https://tallybird.example.com/start' },
          'features.title': 'Less admin, every week',
          'features.text': 'It works with the bank account and the inbox you already have.',
          'features.items': items(
            'name',
            'body',
            ['Receipts match themselves', 'Forward an email or take a photo. The payment it belongs to is found for you.'],
            ['A real accountant', 'A person with a name and a phone number checks every quarter.'],
            ['Tax set aside', 'See every day what is yours to spend and what isn’t.'],
          ),
          'steps.title': 'Ready in one coffee',
          'steps.items': items('name', 'body', ['Connect your bank', 'It can only read. Nothing can be paid from here.'], ['Forward receipts', 'From your phone or your inbox.'], ['Approve and file', 'Read the summary and press one button.']),
          'proof.items': items('value', 'label', ['5 min', 'to connect a bank account'], ['1 price', 'with filing included']),
          'testimonial.quote': 'I opened it in January and there was nothing left to do. I checked twice.',
          'testimonial.author': 'Kim Placeholder',
          'testimonial.role': 'Invented for this demo',
          'faq.title': 'Good to know',
          'faq.items': items('question', 'answer', ['Can it move my money?', 'No. Access to your bank is read-only.'], ['What if I’m behind?', 'Most people are. The last twelve months are sorted in your first week.']),
          'cta.title': 'Hand over the shoebox',
          'cta.text': 'The first month is free, and leaving takes one click.',
          'cta.label': 'Start a free month',
          'cta.link': { href: 'https://tallybird.example.com/start' },
          'footer.text': 'Tallybird. A fictional product.',
        },
        hiddenSections: [],
        variables: { '--brand': '#8fdcb4', '--corner': '8px' },
      },
    },
  },
  {
    key: 'saltmarsh',
    answers: {
      name: 'Saltmarsh Coffee',
      what: 'We roast on Tuesdays and post on Wednesdays, so your coffee is fresh when it lands.',
      who: 'People who make coffee at home',
      offer: 'Fresh coffee, posted the day after roasting',
      benefits: 'Roasted every week\nFair prices for farms\nSkip a delivery any time',
      cta: 'Choose your coffee',
      link: 'https://saltmarsh.example.com/subscribe',
      email: 'hello@saltmarsh.example.com',
      tone: 'Warm and personal',
    },
    page: null,
  },
]

const unused = () => {
  throw new Error('The demo doesn’t sign anyone in.')
}
/** Someone who fills in a public form. */
const VISITOR: RequestContext = {
  get actor(): Actor {
    throw new ApiError('unauthenticated', 'Sign in to continue.')
  },
  maybeActor: null,
  session: null,
  ip: '',
  startSession: unused,
  endSession: unused,
}

/** What was made before. A demo that was interrupted goes on where it stopped, and one that was deleted stays away. */
const MADE = 'demo.made'

/** Returns how many things were added: 0 when the demo was added before. */
export async function addDemo(s: Services): Promise<number> {
  const user = s.users.owner()
  if (!user) throw new Error('There is no owner yet. Run “setup”, open the link, then try again.')
  const owner: Actor = { userId: user.id, role: 'owner', name: user.name }
  const made = s.db.setting<Record<string, Id>>(MADE) ?? {}
  let added = 0
  const once = async (key: string, make: () => Promise<Id>): Promise<Id> => {
    const before = made[key]
    if (before) return before
    made[key] = await make()
    s.db.setSetting(MADE, made)
    added++
    return made[key]
  }

  // The pages are written below, so no AI is asked for them.
  const { openBuild } = s.threads
  s.threads = { ...s.threads, openBuild: (actor, input) => openBuild(actor, { ...input, prompt: null }) }

  const formId = await once('form', async () => {
    const form = await s.forms.create(owner, { title: FORM.title })
    await s.forms.saveDraft(owner, { formId: form.id, rev: form.rev, draft: FORM })
    return (await s.forms.publish(owner, form.id)).id
  })
  for (const { key, answers, page } of EXAMPLES) {
    const submissionId = await once(`response:${key}`, async () => {
      const { publicId, live } = await s.forms.get(owner, formId)
      await s.publicForms.submit(VISITOR, { publicId, versionId: live!.id, key: `demo-${key}`, answers, trap: '' })
      return (await s.forms.submissions(owner, formId)).find((r) => r.label === answers.name)!.id
    })
    if (page) await once(`project:${key}`, () => addProject(s, owner, submissionId, page))
  }
  return added
}

async function addProject(s: Services, owner: Actor, submissionId: Id, page: Page): Promise<Id> {
  const template = (await s.templates.list(owner)).find((t) => t.name === page.template)?.latest
  if (!template) throw new Error(`The sample template “${page.template}” was renamed or deleted, so its demo project can’t be made.`)
  const { id, draftRev } = await s.projects.create(owner, { prompt: '' })
  await s.projects.updateDraft(owner, { projectId: id, rev: draftRev, patch: { submissionId, templateVersionId: template.id, step: 'review' } })
  await s.projects.confirmBuild(owner, id)
  // Nothing is being built, so the page can be written by hand.
  s.projects.settle(id, 'stopped')
  await s.projects.updateContent(owner, { projectId: id, rev: 0, content: page.content, summary: 'Wrote the demo page' })
  return id
}
