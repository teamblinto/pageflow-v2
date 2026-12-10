import { isList, slotText, validateContent, type ListItemValue, type PageCheck, type PageContent, type SlotManifest } from '@pageflow/shared'
import { clip } from './compose'

/**
 * Turns a plain request into slot changes. It recognises the common refinements
 * and says so plainly when the template can't do what was asked.
 */
export interface EditPlan {
  content: PageContent | null
  changed: string[]
  detail: string
  reply: string
}

const quoted = (text: string) =>
  /[“"']([^”"']{2,})[”"']/.exec(text)?.[1]?.trim() ?? /\b(?:to|say|says|read|reads)\s*:?\s+(?!be\b|have\b|something\b|sound\b)(.{3,})$/is.exec(text)?.[1]?.trim().replace(/[.]$/, '') ?? null

const HUES: [RegExp, (r: number, g: number, b: number) => number][] = [
  [/\bgreen\b/i, (r, g, b) => g - Math.max(r, b)],
  [/\bblue|navy\b/i, (r, g, b) => b - Math.max(r, g)],
  [/\bred|brown|terracotta|rust|orange|warm(er)?\b/i, (r, g, b) => r - Math.max(g, b)],
  [/\bpurple|violet|plum\b/i, (r, g, b) => Math.min(r, b) - g],
  [/\bblack|dark(er)?\b/i, (r, g, b) => -(r + g + b)],
  [/\bbright(er)?|light(er)?\b/i, (r, g, b) => r + g + b],
]
const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.replace('#', ''), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function planEdit(manifest: SlotManifest, content: PageContent, text: string): EditPlan {
  const say = (reply: string): EditPlan => ({ content: null, changed: [], detail: '', reply })
  const ask = text.toLowerCase()
  const labelOf = (key: string) => manifest.sections.find((s) => s.key === key)?.label ?? 'Page details'
  const done = (next: PageContent, changed: string[], detail: string, reply: string): EditPlan => {
    const issue = validateContent(manifest, next)[0]
    return issue ? say(`I can’t make that change. ${issue.message}`) : { content: next, changed, detail, reply }
  }
  const setSlot = (key: string, value: string, reply: (v: string) => string): EditPlan => {
    const def = manifest.slots.find((s) => s.key === key)
    if (!def) return say('This template has no place for that.')
    const fitted = clip(value, def.maxLength)
    return done({ ...content, slots: { ...content.slots, [key]: fitted } }, [labelOf(def.section ?? '')], def.label, reply(fitted))
  }

  // Anything structural belongs to the template.
  if (/\b(pricing|price) (table|section)|\bmap\b|video|gallery|carousel|slider|chat ?bot|new section|two columns|move .+ (above|below|up|down)|font\b/.test(ask))
    return say(
      'This template doesn’t have a place for that, and I can only change its content. You can choose another template, or create a version of this one just for this project.',
    )

  // One label can contain another's words, so the longest one counts.
  const named = manifest.sections.filter((s) => ask.includes(s.label.toLowerCase())).sort((a, b) => b.label.length - a.label.length)[0]
  const section = named ?? manifest.sections.find((s) => ask.includes(s.key) || (s.key === 'faq' && /questions?|faq/.test(ask)) || (s.key === 'testimonial' && /quote|review/.test(ask)))
  if (section && /\b(remove|hide|delete|drop|take out|without)\b/.test(ask)) {
    if (!section.optional) return say(`“${section.label}” is a fixed part of this template, so it can’t be hidden. I can rewrite it instead.`)
    if (content.hiddenSections.includes(section.key)) return say(`“${section.label}” is already hidden.`)
    return done({ ...content, hiddenSections: [...content.hiddenSections, section.key] }, [section.label], 'Hidden', `“${section.label}” is hidden. Ask me to bring it back at any time.`)
  }
  if (section && /\b(show|bring back|restore|unhide|add)\b/.test(ask) && content.hiddenSections.includes(section.key))
    return done(
      { ...content, hiddenSections: content.hiddenSections.filter((k) => k !== section.key) },
      [section.label],
      'Shown',
      `“${section.label}” is back. It still needs real content, so send me the details.`,
    )

  const colour = manifest.variables.find((v) => v.type === 'color')
  const hue = HUES.find(([pattern]) => pattern.test(ask))
  if (colour && /colou?r|brand|palette|theme/.test(ask) || (colour && hue && !/headline|title|text|copy/.test(ask))) {
    const current = content.variables[colour.name] ?? colour.default
    const others = colour.options.filter((o) => o !== current)
    const score = hue?.[1]
    const pick = score ? [...colour.options].sort((a, b) => score(...rgb(b)) - score(...rgb(a)))[0] : others[0]
    if (!pick || pick === current) return say(`That’s already the closest of the ${colour.options.length} colours this template allows.`)
    return done({ ...content, variables: { ...content.variables, [colour.name]: pick } }, [colour.label], pick, `I changed the ${colour.label.toLowerCase()} to the closest of the ${colour.options.length} this template allows.`)
  }

  const newText = quoted(text)
  if (/button|cta|call to action/.test(ask)) {
    if (!newText) return say('What should the button say?')
    const keys = manifest.slots.filter((s) => s.type === 'text' && /cta\.label$/.test(s.key))
    const slots = { ...content.slots }
    for (const s of keys) slots[s.key] = clip(newText, s.maxLength)
    return done({ ...content, slots }, [...new Set(keys.map((k) => labelOf(k.section ?? '')))], 'Button text', `Every button now says “${clip(newText, keys[0]?.maxLength)}”.`)
  }
  const title = slotText(content.slots['hero.title'])
  if (/headline|title|hero|heading/.test(ask)) {
    if (newText) return setSlot('hero.title', newText, (v) => `The headline is now “${v}”.`)
    if (/short|tight|punch|concise|simpl/.test(ask)) {
      const short = title.split(/[,:;–—.]/)[0]?.trim() ?? ''
      const next = short.length < title.length && short.length > 5 ? short : title.split(' ').slice(0, Math.max(3, Math.ceil(title.split(' ').length * 0.6))).join(' ').replace(/\s(a|an|the|and|of|to|at|in|for|without|with|it)$/i, '')
      if (next === title) return say('The headline is already about as short as it can be. Tell me the words you’d like instead.')
      return setSlot('hero.title', next, (v) => `The headline is now “${v}”.`)
    }
    return say('What should the headline say? Give me the exact words, or ask for a shorter one.')
  }
  if (/add .*(benefit|feature|service|reason|step|question)/.test(ask)) {
    const key = /step/.test(ask) ? 'steps.items' : /question/.test(ask) ? 'faq.items' : 'features.items'
    const def = manifest.slots.find((s) => s.key === key)
    const items = content.slots[key]
    const detail = /(?:about|called|:)\s+(.+)$/is.exec(text)?.[1]?.trim()
    if (!def?.fields || !isList(items)) return say('This template has no list for that.')
    if (items.length >= (def.maxItems ?? 12)) return say(`${def.label} already has ${items.length} items, which is the most this template allows.`)
    if (!detail) return say('Tell me what it should say, for example “Add a benefit: Free parking - Right outside the door”.')
    const [name = '', body = ''] = detail.split(/\s+-\s+|:\s+|\s+–\s+/)
    const item: ListItemValue = {}
    def.fields.forEach((f, i) => (item[f.key] = clip((i === 0 ? name : body || name).replace(/^./, (c) => c.toUpperCase()), f.maxLength)))
    return done({ ...content, slots: { ...content.slots, [key]: [...items, item] } }, [labelOf(def.section ?? '')], `${items.length + 1} items`, `I added “${slotText(Object.values(item)[0])}”.`)
  }
  const intro = slotText(content.slots['hero.text'])
  if (/short|tight|trim|concise|less text|cut/.test(ask)) {
    const next = /^.*?[.!?](?=\s|$)/.exec(intro)?.[0] ?? intro
    if (next === intro) return say('The introduction is already one sentence. Which part feels long?')
    return setSlot('hero.text', next, () => 'I cut the introduction to its first sentence. The rest of the page is unchanged.')
  }
  if (newText && /intro|text|paragraph|copy|description|subtitle/.test(ask)) return setSlot('hero.text', newText, () => 'I replaced the introduction with your text.')
  if (/\bundo|revert|go back\b/.test(ask)) return say('Open History and restore the version you want. Nothing is lost when you do.')
  return say(
    'I can change any text, button or colour in this template, and hide or show its optional sections. For example:\n\n- Make the headline shorter\n- Change the button to “Book a call”\n- Use the blue brand colour\n- Hide the questions section',
  )
}

/** Hides optional sections the brief can't fill and asks for the rest, because facts are never invented. */
export function planFix(manifest: SlotManifest, content: PageContent, checks: PageCheck[]): EditPlan {
  const errors = checks.filter((c) => c.severity === 'error')
  const sectionOf = (check: PageCheck) => manifest.sections.find((s) => s.key === manifest.slots.find((slot) => slot.key === check.slot)?.section)
  const hide = [...new Set(errors.map(sectionOf).filter((s) => s?.optional))].filter((s) => s !== undefined)
  const left = errors.filter((c) => !sectionOf(c)?.optional).map((c) => `- ${c.message}`)
  const asks = left.length ? `The brief doesn’t say enough for these, and I won’t make facts up:\n\n${left.join('\n')}\n\nSend me the details, or edit them under Content.` : ''
  if (!hide.length) return { content: null, changed: [], detail: '', reply: asks || 'Nothing needs fixing any more.' }
  const names = hide.map((s) => s.label)
  return {
    content: { ...content, hiddenSections: [...new Set([...content.hiddenSections, ...hide.map((s) => s.key)])] },
    changed: names,
    detail: 'Hidden',
    reply: [`The brief doesn’t cover ${names.join(', ')}, so I hid ${names.length > 1 ? 'those sections' : 'that section'}. You can show ${names.length > 1 ? 'them' : 'it'} again under Content.`, asks].filter(Boolean).join('\n\n'),
  }
}
