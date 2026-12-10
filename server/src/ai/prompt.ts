import type { Message, MessagePart } from '@pageflow/shared'

const PER_MESSAGE = 4000
const IN_TOTAL = 24_000

const partText = (p: MessagePart): string => {
  if (p.type === 'text') return p.text
  if (p.type === 'tool') return `[${p.label}${p.detail ? `: ${p.detail}` : ''}${p.status === 'error' ? ', failed' : ''}]`
  if (p.type === 'confirmation') return `[Asked: ${p.title} Answer: ${p.status}]`
  return `[Saved revision ${p.rev}]`
}

/** The conversation as text, for a model that can't resume its own session. The newest messages win. */
export function transcript(messages: Message[]): string | null {
  const lines: string[] = []
  let left = IN_TOTAL
  for (const m of messages.toReversed()) {
    const text = [...m.parts.map(partText), ...(m.role === 'user' && m.refs.length ? [`[Mentioned: ${m.refs.map((r) => `${r.kind} ${r.id} “${r.label}”`).join(', ')}]`] : [])].join('\n').trim()
    if (!text) continue
    const line = `${m.role === 'user' ? 'Member' : 'You'}: ${text.length > PER_MESSAGE ? `${text.slice(0, PER_MESSAGE)}…` : text}`
    if (line.length > left) {
      lines.push('(Earlier messages are left out.)')
      break
    }
    left -= line.length
    lines.push(line)
  }
  return lines.length ? lines.reverse().join('\n\n') : null
}

export const continuation = (request: string): string => `Your last reply ended before it was finished. Check what is already done, then continue from there without repeating it. The request was:\n\n${request}`
