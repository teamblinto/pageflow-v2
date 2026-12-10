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

const TEMPLATE = 'Lead generation'
interface Example {
  key: string
  answers: Answers & { name: string }
  /** Null: a response that waits for someone to use it. */
  page: PageContent | null
}
/** A brief has no ratings, press or photos, so these pages don't claim any. */
const HIDDEN = ['announcement', 'hero-stars', 'logos', 'steps-rating', 'testimonials', 'testimonials-rating', 'cta-rating', 'picture', 'privacy', 'terms', 'form-company']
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
      slots: {
        'meta.title': 'Fernhill Physio | Treatment with a plan',
        'meta.description': 'Physiotherapy for sports injuries, back pain and recovery after surgery, with a written plan from the first visit.',
        'brand.name': 'Fernhill Physio',
        'header.cta.label': 'Book a visit',
        'hero.eyebrow': 'For runners, desk workers and anyone recovering from surgery',
        'hero.title': 'Move without thinking about it again',
        'hero.text': 'Your first visit is a full assessment. You leave with the cause, a plan for the next weeks and exercises you can do at home.',
        'offer.text': 'Every first visit includes a written plan',
        'points.items': ['Assessment and treatment in the same visit', 'Exercises you can do at home', 'No referral needed'].map((name) => ({ name })),
        'testimonial.quote': 'I had stopped running for two years. Eight weeks after my first visit I ran ten kilometres and slept well.',
        'testimonial.author': 'Robin Sample, invented for this demo',
        'form.link': { href: 'https://fernhill.example.com/book' },
        'form.title': 'Tell us what hurts',
        'form.text': 'We’ll call you back to find a time.',
        'form.name.label': 'Full name',
        'form.email.label': 'Email address',
        'form.phone.label': 'Phone number',
        'form.cta.label': 'Book a first visit',
        'form.note': 'We only use your details to arrange your visit',
        'steps.title': 'From first call to finished',
        'steps.text': 'One person looks after you from the first call to the last exercise.',
        'steps.items': items('name', 'body', ['Tell us what hurts', 'A short call, so you see the right person first time.'], ['Come in', 'Assessment and treatment in the same visit.'], ['Follow your plan', 'We change it as you get better.']),
        'main.cta.label': 'Book a first visit',
        'main.note': 'No referral needed',
        'features.title': 'What we help with',
        'features.text': 'If yours isn’t here, ask us. We’ll say honestly whether we’re the right people.',
        'features.items': items(
          'name',
          'body',
          ['Sports injuries', 'Hands-on treatment and a way back to training that fits your next race.'],
          ['Back and neck pain', 'We look for the cause and teach you the few exercises that matter.'],
          ['Recovery after surgery', 'A week-by-week plan, agreed with your surgeon.'],
        ),
        'faq.title': 'Good to know',
        'faq.text': 'Is your question missing? Write it in the form and we’ll answer when we call.',
        'faq.items': items('question', 'answer', ['Is a referral needed?', 'No. You can book directly, and we write to your doctor if you’d like.'], ['What should I wear?', 'Something you can move in. There is a changing room.']),
        'cta.title': 'Ready to move again?',
        'cta.text': 'Send us a few words about what hurts, or write to hello@fernhill.example.com.',
        'final.cta.label': 'Book a first visit',
        'cta.note': 'You’ll know the plan before treatment starts',
        'usps.items': ['Sports injuries', 'Back and neck pain', 'After surgery'].map((name) => ({ name })),
        'footer.text': 'Fernhill Physio. A fictional business.',
        'contact.text': 'hello@fernhill.example.com · 1 Example Street',
        'footer.secure.label': 'Your details stay with us',
      },
      hiddenSections: HIDDEN,
      variables: { '--brand': '#1f9d55', '--corner': '8px', '--quote-stars': '0px', '--quote-photos': '0px' },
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
      slots: {
        'meta.title': 'Tallybird | Bookkeeping for freelancers',
        'meta.description': 'Tallybird matches receipts, sets tax aside and prepares your return. An accountant checks everything.',
        'brand.name': 'Tallybird',
        'header.cta.label': 'Start free',
        'hero.eyebrow': 'For freelancers who would rather be working',
        'hero.title': 'Your books, done by Friday',
        'hero.text': 'Forward a receipt and carry on. Tallybird finds the payment, sets the tax aside and hands your accountant a tidy quarter.',
        'offer.text': 'The first month is free',
        'points.items': ['Receipts match themselves', 'A real accountant checks every quarter', 'Filing is included in the price'].map((name) => ({ name })),
        'testimonial.quote': 'I opened it in January and there was nothing left to do. I checked twice.',
        'testimonial.author': 'Kim Placeholder, invented for this demo',
        'form.link': { href: 'https://tallybird.example.com/start' },
        'form.title': 'Start your free month',
        'form.text': 'We’ll send a link to connect your bank.',
        'form.name.label': 'Your name',
        'form.email.label': 'Work email',
        'form.phone.label': 'Phone number',
        'form.cta.label': 'Start a free month',
        'form.note': 'Leaving takes one click',
        'steps.title': 'Ready in one coffee',
        'steps.text': 'It works with the bank account and the inbox you already have.',
        'steps.items': items('name', 'body', ['Connect your bank', 'It can only read. Nothing can be paid from here.'], ['Forward receipts', 'From your phone or your inbox.'], ['Approve and file', 'Read the summary and press one button.']),
        'main.cta.label': 'Start a free month',
        'main.note': 'Access to your bank is read-only',
        'features.title': 'Less admin, every week',
        'features.text': 'Everything between a paid invoice and a filed return, in one place.',
        'features.items': items(
          'name',
          'body',
          ['Receipts match themselves', 'Forward an email or take a photo. The payment it belongs to is found for you.'],
          ['A real accountant', 'A person with a name and a phone number checks every quarter.'],
          ['Tax set aside', 'See every day what is yours to spend and what isn’t.'],
        ),
        'faq.title': 'Good to know',
        'faq.text': 'Anything else? Write to team@tallybird.example.com.',
        'faq.items': items('question', 'answer', ['Can it move my money?', 'No. Access to your bank is read-only.'], ['What if I’m behind?', 'Most people are. The last twelve months are sorted in your first week.']),
        'cta.title': 'Hand over the shoebox',
        'cta.text': 'The first month is free, and leaving takes one click.',
        'final.cta.label': 'Start a free month',
        'cta.note': 'An accountant checks everything before it is filed',
        'footer.text': 'Tallybird. A fictional product.',
        'contact.text': 'team@tallybird.example.com',
        'footer.secure.label': 'Your bank access is read-only',
      },
      hiddenSections: [...HIDDEN, 'usps'],
      variables: { '--brand': '#1f5fbf', '--corner': '16px', '--quote-stars': '0px', '--quote-photos': '0px' },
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

async function addProject(s: Services, owner: Actor, submissionId: Id, content: PageContent): Promise<Id> {
  const latest = (await s.templates.list(owner)).find((t) => t.name === TEMPLATE)?.latest
  const template = latest && s.templates.findVersion(latest.id)
  if (!template) throw new Error(`The sample template “${TEMPLATE}” was renamed or deleted, so the demo pages can’t be made.`)
  const { id, draftRev } = await s.projects.create(owner, { prompt: '' })
  await s.projects.updateDraft(owner, { projectId: id, rev: draftRev, patch: { submissionId, templateVersionId: template.id, step: 'review' } })
  await s.projects.confirmBuild(owner, id)
  // Nothing is being built, so the page can be written by hand.
  s.projects.settle(id, 'stopped')
  await s.projects.updateContent(owner, { projectId: id, rev: 0, content: { ...content, slots: { ...template.sample.slots, ...content.slots } }, summary: 'Wrote the demo page' })
  return id
}
