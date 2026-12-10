import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { z } from 'zod'

/**
 * A backup is a .tar.gz with `pageflow.db`, `media/<name>` and, at the end, `manifest.json`.
 * The manifest comes last because it lists what was really written; a file that was cut off
 * has none. Any tar program can open it. This writes and reads only what a backup needs.
 */
export const DATABASE = 'pageflow.db'
export const MANIFEST = 'manifest.json'
export const MEDIA = /^media\/[0-9a-f]{64}\.(png|jpg|webp|gif|pdf)$/

export const manifestSchema = z.object({
  format: z.literal(1),
  /** The Pageflow that made it. Only for people to read: `schemaVersion` decides. */
  version: z.string(),
  schemaVersion: z.number().int().positive(),
  createdAt: z.iso.datetime(),
  files: z.array(z.object({ path: z.string(), bytes: z.number().int().min(0), sha256: z.string() })),
})
export type Manifest = z.infer<typeof manifestSchema>
export type ArchivedFile = Manifest['files'][number]

const BLOCK = 512
/** As much as eleven octal digits can say. */
const MAX_BYTES = 8 ** 11 - 1
const padding = (bytes: number) => Buffer.alloc((BLOCK - (bytes % BLOCK)) % BLOCK)
/** The checksum counts its own eight bytes as spaces. */
const sum = (header: Buffer) => header.reduce((total, byte, i) => total + (i >= 148 && i < 156 ? 32 : byte), 0)

function header(path: string, bytes: number): Buffer {
  if (bytes > MAX_BYTES) throw new Error(`${path} is larger than 8 GB, which doesn’t fit in a backup.`)
  const h = Buffer.alloc(BLOCK)
  const octal = (value: number, at: number, digits: number) => h.write(value.toString(8).padStart(digits, '0'), at, 'latin1')
  h.write(path, 0, 100, 'latin1')
  octal(0o600, 100, 7)
  octal(0, 108, 7)
  octal(0, 116, 7)
  octal(bytes, 124, 11)
  octal(Math.floor(Date.now() / 1000), 136, 11)
  h.write('0', 156, 'latin1')
  h.write('ustar', 257, 'latin1')
  h.write('00', 263, 'latin1')
  octal(sum(h), 148, 6)
  return h
}

export function* packText(path: string, text: string): Generator<Buffer> {
  const data = Buffer.from(text)
  yield header(path, data.length)
  yield data
  yield padding(data.length)
}
/** Reports what was read, so the manifest describes the bytes in the archive. */
export async function* packFile(path: string, source: string, done: (file: ArchivedFile) => void): AsyncGenerator<Buffer> {
  const file = await open(source)
  try {
    const { size } = await file.stat()
    yield header(path, size)
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of file.createReadStream({ autoClose: false }) as AsyncIterable<Buffer>) {
      bytes += chunk.length
      hash.update(chunk)
      yield chunk
    }
    if (bytes !== size) throw new Error(`${path} changed while it was being read.`)
    yield padding(size)
    done({ path, bytes, sha256: hash.digest('hex') })
  } finally {
    await file.close()
  }
}
export const END = Buffer.alloc(2 * BLOCK)

export const damaged = () => new Error('This file is damaged or isn’t a Pageflow backup.')

export async function collect(data: AsyncIterable<Buffer>): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of data) chunks.push(chunk)
  return Buffer.concat(chunks)
}

/** Hands out a stream in the pieces a tar file is made of. */
class Pieces {
  #buffer: Buffer = Buffer.alloc(0)
  readonly #source: AsyncIterator<Buffer>
  constructor(source: AsyncIterable<Buffer>) {
    this.#source = source[Symbol.asyncIterator]()
  }
  async *take(bytes: number): AsyncGenerator<Buffer> {
    let left = bytes
    while (left > 0) {
      if (this.#buffer.length === 0) {
        const next = await this.#source.next()
        if (next.done) throw damaged()
        this.#buffer = next.value
      }
      const piece = this.#buffer.subarray(0, left)
      this.#buffer = this.#buffer.subarray(piece.length)
      left -= piece.length
      yield piece
    }
  }
  all(bytes: number): Promise<Buffer> {
    return collect(this.take(bytes))
  }
  /** Reads to the end, so that gzip checks its own checksum. */
  async rest(): Promise<void> {
    while (!(await this.#source.next()).done);
  }
}

/** Calls `visit` for every file. It has to read `data` to the end. Anything but plain files is refused. */
export async function unpack(source: AsyncIterable<Buffer>, visit: (file: { path: string; bytes: number; data: AsyncIterable<Buffer> }) => Promise<void>): Promise<void> {
  const pieces = new Pieces(source)
  for (;;) {
    const h = await pieces.all(BLOCK)
    if (h.every((byte) => byte === 0)) break
    const text = (from: number, length: number) => h.toString('latin1', from, from + length).split('\0', 1)[0]!.trim()
    const number = (from: number, length: number) => (/^[0-7]+$/.test(text(from, length)) ? Number.parseInt(text(from, length), 8) : Number.NaN)
    const bytes = number(124, 12)
    if (number(148, 8) !== sum(h) || !Number.isSafeInteger(bytes) || text(156, 1) !== '0' || text(345, 155)) throw damaged()
    await visit({ path: text(0, 100), bytes, data: pieces.take(bytes) })
    await pieces.all(padding(bytes).length)
  }
  await pieces.rest()
}
