import { ApiError } from '@pageflow/shared'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { addUpload, formForUpload } from '../forms/uploads'
import type { AppEnv } from '../http/context'
import { notFound } from '../http/errors'
import { LIMITS, network } from '../http/security'
import { workspaceSettings } from '../members/settings'
import type { Services } from '../services'
import { HOUR } from '../util'
import { fileTooLarge, MAX_FILE } from './store'

/** Room for the multipart headers around the file. */
const MAX_BODY = MAX_FILE + 64 * 1024
/** Per minute. Someone can pick five files for each question at once. */
const VISITOR_UPLOADS = 30
const VISITOR_UPLOADS_PER_HOUR = 120
const MEMBER_UPLOADS = 60

const limitBody = (pdf: boolean) =>
  bodyLimit({
    maxSize: MAX_BODY,
    onError: () => {
      throw fileTooLarge(pdf)
    },
  })

async function readUpload(c: Context<AppEnv>): Promise<{ name: string; data: Uint8Array }> {
  const form = await c.req.formData().catch(() => null)
  const [file, ...more] = form?.getAll('file') ?? []
  if (!(file instanceof File) || more.length > 0) throw new ApiError('invalid', 'This file couldn’t be read. Try again.')
  return { name: file.name, data: new Uint8Array(await file.arrayBuffer()) }
}

const hasCopy = (header: string | undefined, etag: string) => header?.split(',').some((tag) => ['*', etag].includes(tag.trim().replace(/^W\//, ''))) ?? false

/** POST /api/upload/media, POST /api/upload/form/:publicId and GET /media/:name. */
export function mediaRoutes(s: Services): Hono<AppEnv> {
  return new Hono<AppEnv>()
    .post(
      '/api/upload/media',
      async (c, next) => {
        const { userId } = c.get('rc').actor
        s.limiter.take(`all:u:${userId}`, LIMITS.member)
        s.limiter.take(`upload:u:${userId}`, MEMBER_UPLOADS)
        await next()
      },
      limitBody(false),
      async (c) => {
        const { data } = await readUpload(c)
        const { url } = await s.media.save({ data, source: 'member', userId: c.get('rc').actor.userId, pdf: false })
        return c.json({ url })
      },
    )
    .post(
      '/api/upload/form/:publicId',
      async (c, next) => {
        const from = network(c.get('rc').ip)
        s.limiter.take(`all:ip:${from}`, LIMITS.visitor)
        s.limiter.take(`upload:ip:${from}`, VISITOR_UPLOADS)
        s.limiter.take(`upload-hour:ip:${from}`, VISITOR_UPLOADS_PER_HOUR, HOUR)
        // Refuse before reading 5 MB that nobody asked for.
        formForUpload(s, c.req.param('publicId'))
        await next()
      },
      limitBody(true),
      async (c) => c.json(await addUpload(s, c.req.param('publicId'), { ...(await readUpload(c)), ip: c.get('rc').ip })),
    )
    .get('/media/:name', async (c) => {
      const file = s.media.find(c.req.param('name'))
      // Throws when nobody is signed in: clients' files are only for the team. Invites and public forms show the logo.
      if (!file || file.url !== workspaceSettings(s.db).logo) void c.get('rc').actor
      if (!file) throw notFound('file')
      const etag = `"${file.name}"`
      const headers = {
        ETag: etag,
        // The name is the hash of the content, so it never changes.
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
      }
      if (hasCopy(c.req.header('if-none-match'), etag)) return c.body(null, 304, headers)
      const data = await s.media.read(file.name)
      return c.body(new Uint8Array(data), 200, {
        ...headers,
        'Content-Type': file.mime,
        // Without a name here, the browser uses the one on the download link: what the client called the file.
        'Content-Disposition': file.mime.startsWith('image/') ? 'inline' : 'attachment',
      })
    })
}
