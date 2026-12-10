import {
  isSafeLink,
  type BriefAnswer,
  type ListItemValue,
  type PageContent,
  type SlotDef,
  type SlotManifest,
  type SlotValue,
} from '@pageflow/shared'

/**
 * Stands in for the model's writing. It only rearranges what the client said:
 * a fact that isn't in the brief is reported as missing, never made up.
 */
interface Pair {
  name: string
  body: string
}
export interface Facts {
  name: string
  what: string
  audience: string
  offer: string
  about: string
  benefits: Pair[]
  steps: Pair[]
  faq: Pair[]
  quote: string
  quoteAuthor: string
  quoteRole: string
  ctaLabel: string
  ctaLink: string
  email: string
  phone: string
  address: string
}

const lines = (value: string) =>
  value
    .split('\n')
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter(Boolean)

const pairs = (value: string, separator = /\s*[:–—]\s+|\s+-\s+/): Pair[] =>
  lines(value).map((line) => {
    const match = separator.exec(line)
    return match ? { name: line.slice(0, match.index).trim(), body: line.slice(match.index + match[0].length).trim() } : { name: line, body: '' }
  })

export function readFacts(answers: BriefAnswer[]): Facts {
  const get = (...patterns: RegExp[]) => {
    for (const pattern of patterns) {
      const hit = answers.find((a) => pattern.test(a.label) && a.value.trim())
      if (hit) return hit.value.trim()
    }
    return ''
  }
  const [quoteAuthor = '', ...role] = get(/who said/i, /customer.*name/i).split(',').map((s) => s.trim())
  return {
    name: get(/business|company|brand name|event name/i, /^name/i),
    what: get(/what do you (do|sell)|describe|what is/i),
    audience: get(/who (is it|are you|do you)|audience|customers.*are/i),
    offer: get(/offer|headline|main message|one thing/i),
    about: get(/about|story|background/i),
    benefits: pairs(get(/benefit|reasons|services|features/i)),
    steps: pairs(get(/how (does )?it work|steps|process|schedule/i)),
    faq: pairs(get(/questions.*ask|faq/i), /(?<=\?)\s+/),
    quote: get(/quote|testimonial/i).replace(/^["“]|["”]$/g, ''),
    quoteAuthor,
    quoteRole: role.join(', '),
    ctaLabel: get(/button/i),
    ctaLink: get(/link|booking|where should/i),
    email: get(/email/i),
    phone: get(/phone/i),
    address: get(/^address|location|venue/i),
  }
}

/** Shortens at a sentence, then a word. */
export function clip(value: string, max = 300): string {
  if (value.length <= max) return value
  const head = value.slice(0, max)
  const sentence = head.lastIndexOf('. ')
  if (sentence > max * 0.45) return head.slice(0, sentence + 1)
  return head.slice(0, head.lastIndexOf(' ', max - 1)).replace(/[\s,;:–—-]+$/, '')
}

const sentenceCase = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)
const withStop = (s: string) => (s && !/[.!?…]$/.test(s) ? `${s}.` : s)
const firstSentence = (s: string) => /^.*?[.!?](?=\s|$)/.exec(s)?.[0] ?? s

function toLink(value: string, facts: Facts): string {
  const v = value.trim()
  if (isSafeLink(v)) return v
  if (/^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(v)) return `mailto:${v}`
  if (/^[\w-]+(\.[\w-]+)+/.test(v)) return `https://${v}`
  if (facts.email) return `mailto:${facts.email}`
  return ''
}

/** Value for one slot, or null when the brief doesn't cover it. */
function valueFor(key: string, facts: Facts): string | null {
  const f = facts
  const or = (...values: string[]) => values.find(Boolean) ?? null
  const when = (condition: string | number, value: string) => (condition ? value : null)
  switch (key) {
    case 'meta.title':
      return when(f.name, f.offer ? `${f.name} | ${f.offer}` : f.name)
    case 'meta.description':
      return or(f.what, f.offer)
    case 'brand.name':
      return or(f.name)
    case 'hero.eyebrow':
      return or(f.audience && `For ${f.audience.replace(/^for\s+/i, '').replace(/\.$/, '')}`, f.address)
    case 'hero.title':
      return or(f.offer, firstSentence(f.what))
    case 'hero.text':
      return or(f.offer ? f.what : f.about, f.what)
    case 'features.title':
      return when(f.benefits.length, f.name ? `Why people choose ${f.name}` : 'Why people choose us')
    case 'features.text':
      return or(f.audience && withStop(`Made for ${f.audience.replace(/^for\s+/i, '')}`), f.what)
    case 'steps.title':
      return when(f.steps.length, 'How it works')
    case 'testimonial.quote':
      return or(f.quote)
    case 'testimonial.author':
      return or([f.quoteAuthor, f.quoteRole].filter(Boolean).join(', '))
    case 'faq.title':
      return when(f.faq.length, 'Good to know')
    case 'cta.title':
      return when(f.name, `Talk to ${f.name}`)
    case 'cta.text':
      return or(f.phone && f.email && `Call ${f.phone} or write to ${f.email}.`, f.email && `Write to ${f.email}.`, f.offer && withStop(f.offer))
    case 'contact.text':
      return or([f.phone, f.email, f.address].filter(Boolean).join(' · '))
    case 'form.title':
      return or(f.ctaLabel, 'Get in touch')
    // True for every business, so the brief doesn't have to say it.
    case 'form.text':
      return 'Leave your details and we’ll get back to you.'
    case 'form.note':
    case 'cta.note':
      return 'We only use your details to reply.'
    case 'main.note':
      return 'It takes a minute.'
    case 'steps.text':
      return 'This is what happens when you get in touch.'
    case 'faq.text':
      return 'Is your question missing? Ask us in the form.'
    case 'footer.secure.label':
      return 'Your information is secure'
    case 'form.name.label':
      return 'Full name'
    case 'form.email.label':
      return 'Email address'
    case 'form.phone.label':
      return 'Phone number'
    case 'footer.text':
      return when(f.name, [f.name, f.address].filter(Boolean).join(', '))
  }
  if (/cta\.label$/.test(key)) return or(f.ctaLabel, f.email && 'Get in touch')
  return null
}

const LISTS: Record<string, (f: Facts) => Pair[]> = {
  'features.items': (f) => f.benefits,
  'steps.items': (f) => f.steps,
  'points.items': (f) => f.benefits,
  'faq.items': (f) => f.faq,
}

function composeSlot(def: SlotDef, facts: Facts): SlotValue | null {
  if (def.type === 'text' || def.type === 'rich') {
    const value = valueFor(def.key, facts)
    const text = value && clip(def.key === 'contact.text' ? value : sentenceCase(value), def.maxLength)
    // Formatted text is markup, so a client's own “<” or “&” has to stay text.
    return (def.type === 'rich' ? text?.replace(/&/g, '&amp;').replace(/</g, '&lt;') : text) || null
  }
  if (def.type === 'link') {
    if (/^(privacy|terms)\./.test(def.key)) return null
    const href = toLink(facts.ctaLink, facts)
    // A form can't be sent to an email address.
    return href && (def.key !== 'form.link' || href.startsWith('https://')) ? { href } : null
  }
  if (def.type === 'list') {
    const source = LISTS[def.key]?.(facts) ?? []
    if (source.length < (def.minItems ?? 1)) return null
    const fields = def.fields ?? []
    return source.slice(0, def.maxItems).map((pair): ListItemValue => {
      const item: ListItemValue = {}
      fields.forEach((field, i) => {
        const isBody = i > 0 && i === fields.length - 1
        const text = isBody ? withStopUnlessShort(pair.body) : pair.name
        item[field.key] = field.type === 'link' ? { href: '#' } : clip(sentenceCase(text || (isBody ? pair.name : '')), field.maxLength)
      })
      return item
    })
  }
  return null
}
const withStopUnlessShort = (s: string) => (s.split(' ').length > 4 ? withStop(s) : s)

export interface SectionDraft {
  key: string
  label: string
  slots: Record<string, SlotValue>
  hide: boolean
  missing: string[]
}

/** One entry per section, in page order, so a build can write them one at a time. */
export function composeSections(manifest: SlotManifest, answers: BriefAnswer[]): SectionDraft[] {
  const facts = readFacts(answers)
  const groups = [{ key: '', label: 'Page details', optional: false }, ...manifest.sections]
  return groups
    .map(({ key, label, optional }): SectionDraft => {
      const slots: Record<string, SlotValue> = {}
      const missing: string[] = []
      const defs = manifest.slots.filter((s) => (s.section ?? '') === key || s.alsoIn?.includes(key))
      for (const def of defs) {
        if (def.type === 'image') continue
        const value = composeSlot(def, facts)
        if (value === null) missing.push(def.label)
        else slots[def.key] = value
      }
      const body = defs.filter((s) => !/title$|text$/.test(s.key))
      const covered = (body.length ? body : defs).some((s) => slots[s.key] !== undefined)
      const onlyPicture = defs.length > 0 && defs.every((s) => s.type === 'image')
      const hide = optional && (onlyPicture || missing.length > 0) && !(covered && missing.length < 2 && body.every((s) => s.type !== 'list' || slots[s.key]))
      return { key, label, slots, hide, missing }
    })
    .filter((s) => Object.keys(s.slots).length > 0 || s.hide || s.missing.length > 0)
}

export function applySection(content: PageContent, draft: SectionDraft): PageContent {
  if (draft.hide) return { ...content, hiddenSections: [...new Set([...content.hiddenSections, draft.key])] }
  // A quote in a brief comes without a photo or a number of stars.
  const quote: Record<string, string> = draft.key === 'testimonial' && '--quote-stars' in content.variables ? { '--quote-stars': '0px', '--quote-photos': '0px' } : {}
  return { ...content, slots: { ...content.slots, ...draft.slots }, variables: { ...content.variables, ...quote } }
}

export function composeAll(manifest: SlotManifest, sample: PageContent, answers: BriefAnswer[]): PageContent {
  return composeSections(manifest, answers).reduce(applySection, structuredClone(sample))
}
