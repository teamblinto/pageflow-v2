import { json, text, type Json } from '../ai/json'
import type { FigmaTool } from './process'

const MAX_PICTURE = 20 * 1024 * 1024

export interface FigmaResult {
  text: string
  images: Uint8Array[]
  /** The call reached Figma, which then said no. `text` is its reason. */
  isError: boolean
}

/** Where members and requests may be sent, whatever an answer says. `server` is only another one in tests. */
export function isFigma(address: string, server: string): boolean {
  const to = URL.parse(address)
  const own = new URL(server)
  if (!to || to.username || to.password) return false
  return own.hostname === 'mcp.figma.com' ? to.protocol === 'https:' && to.port === '' && /(^|\.)figma\.com$/.test(to.hostname) : to.origin === own.origin
}

function parsed(value: string): Json {
  try {
    return json(JSON.parse(value))
  } catch {
    return {}
  }
}

/** The address itself is the permission, so no login goes with it. */
async function picture(address: string, server: string, signal: AbortSignal): Promise<Uint8Array> {
  if (!isFigma(address, server)) throw new TypeError('This address isn’t Figma’s.')
  const res = await fetch(address, { redirect: 'error', signal })
  const parts: Uint8Array[] = []
  let size = 0
  if (!res.ok || !res.body || !/^image\/(png|jpeg|webp)\b/.test(res.headers.get('content-type') ?? '')) {
    await res.body?.cancel()
    throw new TypeError('Figma sent no picture.')
  }
  for await (const part of res.body) {
    size += part.byteLength
    if (size > MAX_PICTURE) throw new RangeError('The picture is too big.')
    parts.push(part)
  }
  return Buffer.concat(parts)
}

/** What a tool answered. A screenshot comes as an address, which is opened here. */
export async function toResult(tool: FigmaTool, { content, isError }: { content: Json[]; isError: boolean }, server: string, signal: AbortSignal): Promise<FigmaResult> {
  const texts: string[] = []
  const images: Uint8Array[] = []
  for (const item of content) {
    const said = text(item['text'])
    if (item['type'] === 'image' && item['data']) images.push(Buffer.from(text(item['data']), 'base64'))
    if (item['type'] !== 'text' || !said) continue
    const address = tool === 'get_screenshot' ? text(parsed(said)['image_url']) : ''
    if (address) images.push(await picture(address, server, signal))
    else texts.push(said)
  }
  return { text: texts.join('\n\n'), images, isError }
}

/** Null when Figma doesn't say. */
export function accountIn(content: Json[]): string | null {
  const answer = parsed(text(content[0]?.['text']))
  const who = answer['whoami'] ? json(answer['whoami']) : answer
  return (text(who['email']) || text(who['handle'])).slice(0, 200) || null
}
