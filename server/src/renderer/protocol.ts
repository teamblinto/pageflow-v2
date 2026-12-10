import { z } from 'zod'
import type { RenderInput, RenderResult } from '../services'

/**
 * What the server and the renderer process say to each other. The renderer imports this,
 * so nothing here may need settings, secrets or the database.
 */

/** Never resolves. The renderer answers it itself. HTTPS, because published pages are HTTPS too. */
export const RENDER_ORIGIN = 'https://page.invalid'
export const RENDER_MEDIA = `${RENDER_ORIGIN}/media/`

/** Images one page may have together, before base64. */
export const MAX_RENDER_MEDIA = 48 * 1024 * 1024
export const MAX_REQUEST = 96 * 1024 * 1024
export const MAX_RESPONSE = 64 * 1024 * 1024
/** A longer page is cut off in its picture. */
export const MAX_SCREENSHOT_HEIGHT = 6000

const bytes = z.base64().transform((v) => new Uint8Array(Buffer.from(v, 'base64')))
export const renderRequest = z.strictObject({
  html: z.string(),
  media: z.array(z.strictObject({ name: z.string().regex(/^[\w.-]+$/), mime: z.string().regex(/^image\/[\w.+-]+$/), data: bytes })).max(1000),
  width: z.number().int().min(200).max(4000),
  screenshot: z.boolean(),
})
const section = z.string().max(200).nullable()
/** The renderer runs code we don't trust, so its answer is checked as well. */
export const renderResponse = z.strictObject({
  overflow: z.number().min(0),
  overflowSection: section,
  brokenImages: z.array(z.strictObject({ src: z.string().max(400), section })).max(50),
  scriptErrors: z.array(z.string().max(400)).max(5),
  height: z.number().min(0),
  screenshot: bytes.nullable(),
})
export const renderFailure = z.object({ message: z.string().max(500) })

const base64 = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64')
export const encodeRequest = (input: RenderInput): string => JSON.stringify({ ...input, media: input.media.map((m) => ({ ...m, data: base64(m.data) })) })
export const encodeResponse = (result: RenderResult): string => JSON.stringify({ ...result, screenshot: result.screenshot && base64(result.screenshot) })

/** The whole body as text, or null when it is larger than `max`. */
export async function readText(body: AsyncIterable<Uint8Array>, max: number): Promise<string | null> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of body) {
    size += chunk.byteLength
    if (size > max) return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}
