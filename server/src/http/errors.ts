import { ApiError, type ApiErrorCode } from '@pageflow/shared'
import type { ErrorHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import type { Logger } from '../log'
import type { AppEnv } from './context'

const STATUS: Record<ApiErrorCode, ContentfulStatusCode> = {
  unauthenticated: 401,
  forbidden: 403,
  reauth_required: 403,
  not_found: 404,
  invalid: 422,
  conflict: 409,
  expired: 410,
  ai_unavailable: 503,
  ai_limit: 503,
  rate_limited: 429,
  network: 500,
}

const problem = (issue: z.core.$ZodIssue) =>
  issue.code === 'too_big' && issue.origin === 'string' ? `Use at most ${issue.maximum.toLocaleString('en')} characters.` : issue.code === 'too_big' && issue.origin === 'array' ? `Use at most ${issue.maximum.toLocaleString('en')}.` : 'This isn’t valid.'
/** Names each field by its place in the argument, such as `name` or `draft.fields.2.label`. */
function refusedArguments(issues: z.core.$ZodIssue[]): ApiError {
  const fields = Object.fromEntries(issues.slice(0, 20).map((i) => [i.path.slice(1).join('.') || 'value', problem(i)]))
  const long = issues.find((i) => i.code === 'too_big' && i.origin === 'string')
  return new ApiError('invalid', long ? `Some text is too long. ${problem(long)}` : 'Something in this request isn’t valid.', fields)
}

/** Services throw `ApiError`, which is safe to show. Anything else is a bug: log it and say nothing about it. */
export const errorHandler = (log: Logger): ErrorHandler<AppEnv> => (err, c) => {
  const respond = (e: ApiError) => c.json({ error: { code: e.code, message: e.message, fields: e.fields } }, STATUS[e.code])
  if (err instanceof ApiError) return respond(err)
  if (err instanceof z.ZodError) {
    log.warn('refused arguments', { path: c.req.path, issues: err.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) })
    return respond(refusedArguments(err.issues))
  }
  if (err instanceof HTTPException) return respond(new ApiError('invalid', err.status === 413 ? 'This is too large to send.' : 'This request isn’t valid.'))
  log.error('unexpected error', { method: c.req.method, path: c.req.path, err })
  return respond(new ApiError('network', 'Something went wrong on our side. Try again.'))
}

export const invalid = (fields: Record<string, string>) => new ApiError('invalid', Object.values(fields)[0] ?? 'Check the form.', fields)
export const notFound = (what: string) => new ApiError('not_found', `This ${what} doesn’t exist or was deleted.`)
