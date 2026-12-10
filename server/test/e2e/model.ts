import type { FakeScript, FakeTurn } from '../fakeProvider'

/** Plays Claude in the browser tests: it understands a few sentences and works only with the real tools. */

const quoted = (text: string) => /“([^”]+)”/.exec(text)?.[1] ?? ''
const revision = (text: string) => Number(/revision:? (\d+)/i.exec(text)?.[1])
const idOf = (text: string, kind: string) => new RegExp(`${kind} ([\\w-]+)`).exec(text)?.[1] ?? ''
const request = (prompt: string) => prompt.slice(prompt.lastIndexOf('essage:') + 7)
/** Stops the turn when a tool refuses something the script counts on, so a test fails where it went wrong. */
async function must(turn: FakeTurn, name: string, args?: unknown): Promise<string> {
  const { text, isError } = await turn.tool(name, args)
  if (isError) throw new Error(`${name}: ${text}`)
  return text
}
const answer = (brief: string, label: string) => {
  const lines = brief.split('\n')
  return lines[lines.indexOf(label) + 1] ?? ''
}

async function build(turn: FakeTurn): Promise<void> {
  await turn.say('I’ll read the brief first.')
  const brief = await must(turn, 'read_brief')
  const name = answer(brief, 'Business name')
  const photo = /src (\/media\/\S+)/.exec(brief)?.[1]
  let rev = revision(await must(turn, 'read_page'))
  const write = async (change: object) => void (rev = revision(await must(turn, 'write_page', { rev, ...change })))
  if (photo) await must(turn, 'view_image', { src: photo })
  const list = (first: string, second: string, ...rows: [string, string][]) => rows.map(([a, b]) => ({ [first]: a, [second]: b }))
  // Nobody sent a rating, a quote or an offer, so those sections are left out.
  await write({
    hide: ['announcement', 'hero-stars', 'offer', 'testimonial', 'form-company', 'logos', 'steps-rating', 'testimonials', 'testimonials-rating', 'cta-rating', 'usps', 'privacy', 'terms', 'contact', ...(photo ? [] : ['picture'])],
    slots: {
      'meta.title': `${name} | Solar for family homes`, 'meta.description': 'Solar panels planned and fitted by one local team.', 'brand.name': name, 'header.cta.label': 'Get a quote',
      'hero.eyebrow': 'For family homes', 'hero.title': 'Sunlight that pays its way', 'hero.text': answer(brief, 'What do you do?'), 'points.items': [{ name: 'One team from start to finish' }, { name: 'A clear price before we start' }],
      'form.link': { href: 'https://brightwell.example.com/quote' }, 'form.title': 'Ask for your plan', 'form.text': 'Tell us how to reach you.', 'form.cta.label': 'Get a free quote', 'form.note': 'We only use your details to reply.',
    },
  })
  await turn.sleep(400)
  await write({
    slots: {
      'steps.title': 'How it goes', 'steps.text': 'From the first call to the first sunny day.', 'steps.items': list('name', 'body', ['Call us', 'Tell us about your home.'], ['Get a plan', 'With a clear price.'], ['Switch on', 'We fit it and show you how it works.']),
      'main.cta.label': 'Get a free quote', 'main.note': 'The quote is free',
      'features.title': 'What we do', 'features.text': 'One team from the first call to the last cable.',
      'features.items': list('name', 'body', ['Planning', 'We measure your roof and your use.'], ['Fitting', 'Our own people do the work.'], ['Care', 'We check the system every year.']),
      ...(photo ? { 'features.image': { src: photo, alt: 'Solar panels on a roof' } } : {}),
    },
  })
  await turn.sleep(400)
  await write({
    slots: {
      'faq.title': 'Good to know', 'faq.text': 'Anything else? Ask us in the form.', 'faq.items': list('question', 'answer', ['Does it work in winter?', 'Yes, with less power than in summer.'], ['Who does the paperwork?', 'We do.']),
      'cta.title': 'Ready for the sun?', 'cta.text': 'Tell us about your roof and we’ll call you back.', 'final.cta.label': 'Get a free quote', 'cta.note': 'The quote is free', 'footer.text': name,
    },
  })
  await must(turn, 'check_page')
  await must(turn, 'view_page', { screen: 'mobile' })
  await turn.say('The first version is written. I left out the ratings and the client quotes, because the brief has none.')
}

async function refine(turn: FakeTurn, text: string): Promise<void> {
  if (text.includes('slowly')) {
    // Long enough to close the tab or restart the server.
    await turn.say('I am thinking about this for a while. '.repeat(60), { delayMs: 100 })
    return
  }
  const rev = revision(await must(turn, 'read_page'))
  await must(turn, 'write_page', { rev, slots: { 'hero.title': quoted(text) } })
  await turn.say('The headline is changed.')
}

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title data-pf-text="meta.title" data-pf-max="70">A workshop for curious people</title>
<link rel="stylesheet" href="styles.css">
</head>
<body>
<main data-pf-section="hero">
<h1 data-pf-text="hero.title" data-pf-max="60">Learn something by hand</h1>
<p data-pf-text="hero.text" data-pf-max="200">Say here what people will make, and what they take home.</p>
<a data-pf-link="hero.link" href="#"><span data-pf-text="hero.label" data-pf-max="30">Save a seat</span></a>
</main>
</body>
</html>
`
const CSS = 'body { margin: 0; font: 1.1rem/1.6 system-ui, sans-serif; color: #222; background: #fff }\nmain { max-width: 40rem; margin: auto; padding: 4rem 1.5rem }\na { color: #14532d }\n'

async function chat(turn: FakeTurn, text: string): Promise<void> {
  if (/create a form/i.test(text)) {
    await must(turn, 'create_form', {
      title: quoted(text),
      questions: [{ type: 'short_text', label: 'Your name', required: true }, { type: 'choice', label: 'Which day suits you?', options: ['Saturday', 'Sunday'] }],
    })
    await turn.say('The form is ready to look at.')
  } else if (/create a template/i.test(text)) {
    const made = await must(turn, 'create_template', { name: quoted(text), description: 'One message and one button.', category: 'Events', html: HTML, css: CSS, js: '' })
    const template = /Saved ([\w-]+)/.exec(made)?.[1]
    await must(turn, 'find_in_template', { template, text: '#14532d' })
    // Its own template, so nobody is asked.
    const edited = await must(turn, 'edit_template', { template, rev: revision(made), edits: [{ file: 'styles.css', find: '#14532d', replace: '#7c2d12' }] })
    const published = await turn.tool('publish_template', { template, rev: revision(edited), notes: 'First version' })
    await turn.say(published.isError ? 'It stays a draft.' : 'The template is published.')
  } else if (/delete/i.test(text)) {
    const id = idOf(await must(turn, 'search', { text: quoted(text) }), 'form')
    const { isError } = await turn.tool('move_to_trash', { kind: 'form', id })
    await turn.say(isError ? 'I left it as it is.' : 'It is in the trash now.')
  } else await turn.say('Hello! What shall we work on?')
}

export const model: FakeScript = (turn) => {
  const { prompt, tools } = turn.input
  if (tools.some((t) => t.name === 'search')) return chat(turn, request(prompt))
  return /The member’s request:/.test(prompt) ? build(turn) : refine(turn, request(prompt))
}
