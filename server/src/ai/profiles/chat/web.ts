import type { Message } from '@pageflow/shared'
import { z } from 'zod'
import type { createPageReader } from '../../../egress'
import type { Services } from '../../../services'
import { defineTool, ToolError, type AnyTool } from '../../contract'
import { output, shorten, untrusted } from '../text'

export type PageReader = ReturnType<typeof createPageReader>

const FULL = /https?:\/\/[^\s<>"“”]+/gi
/** `example.com/about` as people type it. Not the second half of an email address, and not a part of a longer name. */
const BARE = /(?<![\p{L}\p{N}@._/:-])(?:[a-z0-9](?:[a-z0-9-]{0,62})\.)+[a-z]{2,24}(?::\d{1,5})?(?:[/?#][^\s<>"“”]*)?(?![\p{L}\p{N}@])/giu

/** The same address in one spelling. The part after # never reaches a server. */
function normal(address: string): string | null {
  const url = URL.parse(address)
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) return null
  url.hash = ''
  return url.href
}
/** Punctuation after an address belongs to the sentence, unless it closes a bracket in the address. */
function trimmed(address: string): string {
  let text = address.replace(/[.,;:!?'’…*_]+$/, '')
  while (/[)\]}]$/.test(text) && !/[([{]/.test(text)) text = text.slice(0, -1).replace(/[.,;:!?'’…*_]+$/, '')
  return text
}

/**
 * Addresses the members of this chat typed themselves. Names of mentioned things are taken out
 * first, because the composer puts them into the message and a response is named by its client.
 */
export function typedAddresses(messages: Pick<Message, 'role' | 'parts' | 'refs'>[]): Set<string> {
  const found = new Set<string>()
  for (const { role, parts, refs } of messages) {
    if (role !== 'user') continue
    const labels = refs.map((r) => `@${r.label}`).sort((a, b) => b.length - a.length)
    const text = labels.reduce((rest, label) => rest.replaceAll(label, ' '), parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n'))
    const full = text.match(FULL) ?? []
    const bare = (text.replace(FULL, ' ').match(BARE) ?? []).map((a) => `https://${a}`)
    for (const address of [...full, ...bare]) {
      const url = normal(trimmed(address))
      if (url) found.add(url)
    }
  }
  return found
}

export function webTools(s: Services, read: PageReader): AnyTool[] {
  return [
    defineTool({
      name: 'fetch_page', effect: 'read', input: { url: z.string().min(1).max(2000) },
      description: 'Reads a web page as text. Only for addresses a member typed in this chat, exactly as they typed them.',
      label: () => 'Opening a web page',
      run: async (args, scope) => {
        // An address can carry data away, so neither the model nor anything it has read may choose one.
        const url = normal(/^https?:\/\//i.test(args.url) ? args.url : `https://${args.url}`)
        if (!url || !typedAddresses(s.threads.snapshot(scope.actor, scope.thread.id).messages).has(url))
          throw new ToolError('Only addresses that a member typed in this chat can be opened, exactly as they typed them. If this page matters, ask the member to send its address.')
        const page = await read(url, scope.signal)
        return output(`The server answered with status ${page.status}.${page.cut ? ' Only the first part of the page is shown.' : ''}\n${untrusted('web page', `Address: ${page.url}\nTitle: ${page.title}\n\n${page.text}`)}`, { detail: shorten(new URL(page.url).host, 100) })
      },
    }),
  ]
}
