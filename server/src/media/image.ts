import { ApiError } from '@pageflow/shared'
import sharp from 'sharp'

export type Kind = 'png' | 'jpeg' | 'webp' | 'gif' | 'avif' | 'pdf'
export interface Encoded {
  data: Uint8Array
  ext: string
  mime: string
  width: number | null
  height: number | null
}

/** What one decoded image may take: 40 megapixels is more than most cameras make. */
const MAX_PIXELS = 40_000_000
/** All frames together. Longer animations keep their first frame, because encoding them would take minutes. */
const MAX_ANIMATED_PIXELS = 20_000_000
const MAX_FRAMES = 500
const MAX_EDGE = 4096
const TIMEOUT_SECONDS = 20

const starts = (data: Buffer, text: string, at = 0) => data.toString('latin1', at, at + text.length) === text

/** Reads the first bytes. Names and types sent by a browser say nothing. */
export function identify(input: Uint8Array): Kind | null {
  const data = Buffer.from(input.buffer, input.byteOffset, Math.min(input.byteLength, 64))
  if (starts(data, '\x89PNG\r\n\x1a\n')) return 'png'
  if (starts(data, '\xff\xd8\xff')) return 'jpeg'
  if (starts(data, 'RIFF') && starts(data, 'WEBP', 8)) return 'webp'
  if (starts(data, 'GIF87a') || starts(data, 'GIF89a')) return 'gif'
  if (starts(data, 'ftypavif', 4) || starts(data, 'ftypavis', 4)) return 'avif'
  return starts(data, '%PDF-') ? 'pdf' : null
}

/** PDFs stay as they are, which is why they are only ever downloaded. */
export function checkPdf(data: Uint8Array): Encoded {
  if (!Buffer.from(data.buffer, data.byteOffset, data.byteLength).includes('%%EOF')) throw new ApiError('invalid', 'This PDF couldn’t be read. It may be damaged.')
  return { data, ext: 'pdf', mime: 'application/pdf', width: null, height: null }
}

function explain(err: unknown): ApiError {
  const text = err instanceof Error ? err.message : ''
  if (/pixel limit/i.test(text)) return new ApiError('invalid', 'This image has too many pixels. Use a smaller one.')
  if (/timeout/i.test(text)) return new ApiError('invalid', 'This image takes too long to read. Use a simpler one.')
  return new ApiError('invalid', 'This image couldn’t be read. It may be damaged.')
}

/**
 * Decodes the image and writes a new one, so nothing but its pixels is kept: no location,
 * no comments and no second file hidden behind it. Formats stay the same, except that AVIF
 * becomes WebP, which every browser and tool opens.
 */
export async function encodeImage(data: Uint8Array, kind: Exclude<Kind, 'pdf'>): Promise<Encoded> {
  const open = (animated: boolean) => sharp(data, { limitInputPixels: MAX_PIXELS, failOn: 'error', sequentialRead: true, animated }).timeout({ seconds: TIMEOUT_SECONDS })
  try {
    const meta = await open(false).metadata()
    if (meta.format !== (kind === 'avif' ? 'heif' : kind)) throw new Error('another format')
    const frames = kind === 'gif' || kind === 'webp' ? (meta.pages ?? 1) : 1
    const animated = frames > 1 && frames <= MAX_FRAMES && meta.width * meta.height * frames <= MAX_ANIMATED_PIXELS
    // Animations can't be rotated, and no camera makes them.
    const upright = animated ? open(true) : open(false).autoOrient()
    const image = upright.resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true }).toColourspace('srgb')
    const output = {
      png: () => image.png({ compressionLevel: 9, palette: meta.isPalette ?? false }),
      jpeg: () => image.jpeg({ quality: 88, chromaSubsampling: '4:4:4', mozjpeg: true }),
      webp: () => image.webp({ quality: 88 }),
      gif: () => image.gif({ effort: 4 }),
      avif: () => image.webp({ quality: 88 }),
    }[kind]()
    const { data: encoded, info } = await output.toBuffer({ resolveWithObject: true })
    return { data: encoded, ext: info.format === 'jpeg' ? 'jpg' : info.format, mime: `image/${info.format}`, width: info.width, height: info.pageHeight ?? info.height }
  } catch (err) {
    throw explain(err)
  }
}
