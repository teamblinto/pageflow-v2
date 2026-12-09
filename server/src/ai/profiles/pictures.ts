import sharp, { type Sharp } from 'sharp'
import { ToolError, type ToolContent } from '../contract'

/** Pictures for the model: small enough to send, large enough to read. */

/** Providers refuse images of a few megabytes. */
const MAX_BYTES = 2_500_000
const SLICE = 1500
const PER_CALL = 3
export const SCREENS = { mobile: 390, desktop: 1280 } as const
export type Screen = keyof typeof SCREENS

async function png(image: Sharp): Promise<ToolContent> {
  const best = await image.clone().png().toBuffer()
  // 256 colours take at most one byte per pixel.
  const data = best.length > MAX_BYTES ? await image.clone().png({ palette: true }).toBuffer() : best
  return { type: 'image', data: data.toString('base64'), mimeType: 'image/png' }
}

/** A tall screenshot from top to bottom in pieces, because a model shrinks tall pictures until nobody can read them. */
export async function screenshotParts(shot: Uint8Array, part: number): Promise<{ images: ToolContent[]; parts: number }> {
  const { width, height } = await sharp(shot).metadata()
  const count = Math.ceil(height / SLICE)
  const parts = Math.ceil(count / PER_CALL)
  if (part > parts) throw new ToolError(`There ${parts === 1 ? 'is only 1 part' : `are only ${parts} parts`}.`)
  const images: ToolContent[] = []
  for (let i = (part - 1) * PER_CALL; i < Math.min(count, part * PER_CALL); i++) {
    const top = i * SLICE
    images.push(await png(sharp(shot).extract({ left: 0, top, width, height: Math.min(SLICE, height - top) }).resize({ width: 1024, withoutEnlargement: true })))
  }
  return { images, parts }
}

/** An uploaded picture. Only the first frame of an animation. */
export const pictureOf = (data: Uint8Array): Promise<ToolContent> => png(sharp(data).resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).toColourspace('srgb'))
