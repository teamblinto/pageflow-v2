import type { Answers, FieldType, FormField, FormSchema } from '@pageflow/shared'

export const DEFAULT_PROMPT = 'Create a landing page from this client brief using the selected template.'

const field = (id: string, type: FieldType, label: string, required = false, extra: Partial<FormField> = {}): FormField => ({
  id,
  type,
  label,
  help: '',
  required,
  ...extra,
})

export const briefForm: FormSchema = {
  title: 'Landing page brief',
  description: 'Tell us about your business. It takes about ten minutes, and short answers are fine.',
  submitLabel: 'Send brief',
  thanksMessage: 'Thanks, we have everything we need to start. You’ll hear from us within two working days.',
  fields: [
    field('s1', 'section', 'Your business'),
    field('name', 'short_text', 'Business name', true),
    field('what', 'long_text', 'What do you do?', true, { help: 'Two or three sentences, in the words you’d use with a customer.' }),
    field('who', 'short_text', 'Who is it for?', true),
    field('about', 'long_text', 'Your story, in brief'),
    field('s2', 'section', 'Your page'),
    field('offer', 'short_text', 'Main message or offer', true, { help: 'The one thing a visitor should remember.' }),
    field('benefits', 'long_text', 'Services or benefits', true, { help: 'Three to six, one per line. For example, “Fast: ready in two days”.' }),
    field('steps', 'long_text', 'How does it work?', false, { help: 'One step per line.' }),
    field('stats', 'long_text', 'Numbers you’re proud of', false, { help: 'One per line. For example, “12 years: in business”.' }),
    field('faq', 'long_text', 'Questions customers ask', false, { help: 'One per line, with the answer after the question mark.' }),
    field('quote', 'long_text', 'A quote from a customer'),
    field('quoteBy', 'short_text', 'Who said it?', false, { help: 'Name, then role or city.' }),
    field('s3', 'section', 'Getting in touch'),
    field('cta', 'short_text', 'Button text', true, { placeholder: 'Book a visit' }),
    field('link', 'url', 'Where should the button link to?', true, { placeholder: 'https://' }),
    field('email', 'email', 'Public email address', true),
    field('phone', 'phone', 'Public phone number'),
    field('address', 'short_text', 'Address or location'),
    field('tone', 'choice', 'How should it sound?', false, { options: ['Warm and personal', 'Clear and expert', 'Bold and direct'] }),
    field('logo', 'file', 'Logo, if you have one'),
  ],
}

export const eventForm: FormSchema = {
  title: 'Event page brief',
  description: 'For conferences, workshops and open days.',
  submitLabel: 'Send',
  thanksMessage: 'Thanks. We’ll send a first version this week.',
  fields: [
    field('name', 'short_text', 'Event name', true),
    field('what', 'long_text', 'What is the event?', true),
    field('who', 'short_text', 'Who is it for?', true),
    field('date', 'date', 'Date', true),
    field('address', 'short_text', 'Venue or location', true),
    field('benefits', 'long_text', 'Reasons to attend', true, { help: 'One per line.' }),
    field('format', 'checkboxes', 'Format', false, { options: ['Talks', 'Workshops', 'Panel', 'Networking'] }),
    field('link', 'url', 'Ticket link', true),
    field('cta', 'short_text', 'Button text', true),
    field('email', 'email', 'Contact email', true),
  ],
}

export const testimonialForm: FormSchema = {
  title: 'Testimonial request',
  description: 'Two quick questions about working with us.',
  submitLabel: 'Send',
  thanksMessage: 'Thank you. That means a lot.',
  fields: [
    field('quote', 'long_text', 'What changed for you?', true),
    field('who', 'short_text', 'Your name and role', true),
    field('ok', 'choice', 'May we publish this?', true, { options: ['Yes', 'Yes, without my name', 'No'] }),
  ],
}

export const brandForm: FormSchema = {
  title: 'Brand questionnaire 2025',
  description: 'Replaced by the landing page brief.',
  submitLabel: 'Submit',
  thanksMessage: 'Thanks for your answers.',
  fields: [
    field('name', 'short_text', 'Company name', true),
    field('what', 'long_text', 'Describe the company', true),
    field('words', 'short_text', 'Three words that describe the brand'),
  ],
}

export const briefAnswers: Record<'northline' | 'harbour' | 'ledgerly' | 'wren' | 'brightwell' | 'solene', Answers> = {
  northline: {
    name: 'Northline Physio',
    what: 'We treat sports injuries, back pain and post-surgery recovery. Every first visit includes a full assessment and a written plan you can follow at home.',
    who: 'runners, desk workers and anyone recovering from surgery',
    about: 'Started in 2013 by two physiotherapists who wanted longer appointments and fewer of them.',
    offer: 'Move without thinking about it again',
    benefits:
      'Sports injuries: Hands-on treatment and a return-to-running plan built around your next race.\nBack and neck pain: Find the cause, not just the sore spot, and learn the five exercises that matter.\nPost-surgery rehab: Week-by-week recovery agreed with your surgeon.\nWorkplace assessments: We visit your office and adjust the desks people actually use.',
    steps:
      'Tell us what hurts: A ten-minute call, so you see the right person first time.\nFirst visit: Forty-five minutes of assessment and treatment.\nYour plan: Exercises on video, with changes as you improve.',
    stats: '13 years: in the same building on Mill Street\n45 min: for every first appointment\n2 days: average wait for a visit',
    faq: 'Do I need a referral? No. You can book directly, and we’ll write to your doctor if you’d like.\nDo you work with insurers? Yes, with most of them. Bring your policy number to the first visit.\nWhat should I wear? Something you can move in. There’s a changing room.',
    quote: 'I’d stopped running for two years. Eight weeks after my first visit I did ten kilometres and slept fine.',
    quoteBy: 'Hanna Virtanen, half-marathon runner',
    cta: 'Book a first visit',
    link: 'https://northlinephysio.example/book',
    email: 'hello@northlinephysio.example',
    phone: '+44 161 555 0142',
    address: '18 Mill Street, Manchester',
    tone: 'Warm and personal',
  },
  harbour: {
    name: 'Harbour & Oak',
    what: 'We design and build fitted kitchens, libraries and wardrobes in solid timber. One joiner runs your project from the first drawing to the last hinge.',
    who: 'homeowners renovating older houses',
    about: 'A workshop of six joiners in a former boat shed. We take on twelve projects a year, so each one gets our full attention.',
    offer: 'Kitchens built once, for the next fifty years',
    benefits:
      'Drawn to the millimetre: We measure crooked walls properly and design around them.\nSolid timber: Oak, ash and walnut from managed forests within 200 miles.\nOne person to call: Your joiner draws it, builds it and fits it.\nRepairs for life: If a drawer sticks in ten years, we come back.',
    steps:
      'Visit: We come to the house, measure and listen.\nDrawings: Two rounds of drawings and a fixed price.\nBuild: Eight to ten weeks in the workshop. Come and watch.\nFit: Usually five days, swept up every evening.',
    stats: '12: projects a year\n22 years: in the boat shed\n5 days: typical fitting time',
    quote: 'Nothing in our house is square. The kitchen looks as if the house was built around it.',
    quoteBy: 'Tom and Adaeze Reyes, Whitby',
    cta: 'Arrange a visit',
    link: 'https://harbourandoak.example/visit',
    email: 'workshop@harbourandoak.example',
    phone: '+44 1947 555 010',
    address: 'The Boat Shed, Pier Road, Whitby',
    tone: 'Clear and expert',
  },
  ledgerly: {
    name: 'Ledgerly',
    what: 'Ledgerly reads your bank feed, matches receipts and prepares your tax return. An accountant checks everything before it’s filed.',
    who: 'freelancers who would rather be working',
    about: 'Built by a designer and an accountant who were tired of January.',
    offer: 'Your books, done by Friday',
    benefits:
      'Receipts match themselves: Forward an email or take a photo. Ledgerly finds the payment it belongs to.\nA real accountant: Every quarter is reviewed by a person with a name and a phone number.\nTax set aside: See what’s yours to spend and what isn’t, every day.\nInvoices that chase: Polite reminders go out until you’re paid.\nOne clear price: No add-ons for filing.',
    steps:
      'Connect your bank: Read-only access, two minutes.\nForward receipts: From your phone or inbox.\nApprove and file: Check the summary and press one button.',
    stats: '6 hours: saved every month on average\n9,400: freelancers use Ledgerly\n0: late filings last year',
    faq: 'Can Ledgerly move my money? No. Bank access is read-only.\nCan I bring my own accountant? Yes. Invite them for free and they’ll see everything you see.\nWhat if I’m behind on my books? Most people are. We catch up the last 12 months in the first week.',
    quote: 'I opened the app in January and there was nothing left to do. I checked twice.',
    quoteBy: 'Inês Carvalho, illustrator',
    cta: 'Start free for 30 days',
    link: 'https://ledgerly.example/start',
    email: 'team@ledgerly.example',
    tone: 'Bold and direct',
  },
  wren: {
    name: 'Wren Coffee',
    what: 'We roast on Tuesdays and post on Wednesdays, so your coffee is never more than three days old when it lands.',
    who: 'people who make coffee at home and care how it tastes',
    offer: 'Fresh coffee, posted the day after roasting',
    benefits:
      'Roasted weekly: Small batches, every Tuesday.\nPaid fairly: We publish what we pay each farm.\nSkip any time: Pause or change a delivery from a text message.',
    cta: 'Choose your coffee',
    link: 'https://wrencoffee.example/subscribe',
    email: 'hello@wrencoffee.example',
    address: 'Unit 4, Foundry Lane, Leeds',
    tone: 'Warm and personal',
  },
  brightwell: {
    name: 'Brightwell Solar',
    what: 'We install solar panels and home batteries. You get a fixed price after one visit, and we handle the paperwork with your energy supplier.',
    who: 'homeowners who want lower bills without the sales pitch',
    about: 'A family firm of electricians who moved into solar in 2016.',
    offer: 'Solar at a fixed price, fitted in two days',
    benefits:
      'One visit, one price: The quote is the bill. No extras on the day.\nOur own electricians: No subcontractors on your roof.\nBatteries that fit: Sized from a year of your actual usage.\nPaperwork included: We deal with grid approval and export payments.',
    steps:
      'Roof check: We look at your roof and last year’s bills.\nFixed quote: In writing within 48 hours.\nInstallation: Two days for most homes.',
    stats: '1,150: homes fitted since 2016\n2 days: typical installation\n25 years: panel guarantee',
    faq: 'Will it work on a cloudy day? Yes, at a lower output. We estimate using local weather data, not best-case figures.\nDo I need planning permission? Usually not. We check before you pay anything.\nWhat happens if you go out of business? The guarantee is insurance-backed, so it stays valid.',
    quote: 'The quote was one page and the bill matched it. I’ve never had that from a builder.',
    quoteBy: 'Graham Osei, Derby',
    cta: 'Get a fixed quote',
    link: 'https://brightwellsolar.example/quote',
    email: 'quotes@brightwellsolar.example',
    phone: '+44 1332 555 0178',
    address: '7 Station Approach, Derby',
    tone: 'Clear and expert',
  },
  solene: {
    name: 'Studio Solène',
    what: 'Reformer pilates in groups of six. Every class is taught by a certified instructor who knows your name and your knees.',
    who: 'beginners and people coming back after an injury',
    offer: 'Small classes, strong backs',
    benefits:
      'Six per class: Enough room to be corrected, not enough to hide.\nPlans for injuries: Tell us once and every instructor knows.\nEarly and late: Classes from 6:30 to 20:30, six days a week.',
    stats: '6: people per class\n38: classes a week',
    quote: 'First class where nobody shouted. My back hasn’t complained since March.',
    quoteBy: 'Marguerite Blanc, member since 2023',
    cta: 'Try a class',
    link: 'https://studiosolene.example/trial',
    email: 'bonjour@studiosolene.example',
    address: '9 rue des Tanneurs, Lyon',
    tone: 'Warm and personal',
  },
}

export const eventAnswers: Record<'plainday' | 'openstudio', Answers> = {
  plainday: {
    name: 'Plain Day 2027',
    what: 'A one-day conference on clear writing in public services, with talks in the morning and hands-on sessions after lunch.',
    who: 'content designers, policy teams and service managers',
    date: '2027-03-18',
    address: 'The Assembly Rooms, Leeds',
    // Too few for any template: this project shows the "needs attention" state.
    benefits: 'Real services: Every talk shows a before and an after.\nHands-on afternoon: Bring a page and rewrite it with an editor.',
    format: ['Talks', 'Workshops'],
    link: 'https://plainday.example/tickets',
    cta: 'Get a ticket',
    email: 'team@plainday.example',
  },
  openstudio: {
    name: 'Open Studio Weekend',
    what: 'Forty artists open their doors across the Lace Market for two days.',
    who: 'anyone curious about how things are made',
    date: '2027-05-08',
    address: 'Lace Market, Nottingham',
    benefits:
      'Meet the makers: Ceramicists, printers, weavers and one clockmaker.\nFree to enter: No tickets and no queue.\nMap included: Pick one up at the station.',
    format: ['Networking'],
    link: 'https://openstudio.example/map',
    cta: 'See the map',
    email: 'hello@openstudio.example',
  },
}
