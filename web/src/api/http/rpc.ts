import { ApiError, type ApiErrorCode } from '@pageflow/shared'
// Types only: the table itself would bring the server's validation library into the app.
import type { RpcArgs, RpcMethod, RpcResult } from '@pageflow/shared/rpc'
import { MAX_UPLOAD } from '@/lib/images'

export type Call = <M extends RpcMethod>(method: M, args: RpcArgs<M>, signal?: AbortSignal) => Promise<RpcResult<M>>

/** Longer than anything the server does in one request. */
const TIMEOUT_MS = 120_000

const unreachable = () => new ApiError('network', 'Couldn’t reach the server. Check your connection and try again.')
/** A proxy that answers for a server that is restarting, for example. */
const garbled = () => new ApiError('network', 'The server isn’t answering properly. Try again in a minute.')

const tooLarge = () => new ApiError('invalid', 'This file is too large. Use a smaller one.')

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

function errorOf(body: unknown): ApiError {
  const error = isRecord(body) ? body['error'] : null
  if (!isRecord(error) || typeof error['code'] !== 'string' || typeof error['message'] !== 'string') return garbled()
  return new ApiError(error['code'] as ApiErrorCode, error['message'], isRecord(error['fields']) ? (error['fields'] as Record<string, string>) : {})
}

/** Sends one POST. Always rejects with `ApiError`. */
export async function post(path: string, body: string | FormData, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  let response: Response
  let answer: unknown
  try {
    response = await fetch(path, {
      method: 'POST',
      body,
      credentials: 'same-origin',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(typeof body === 'string' ? { headers: { 'content-type': 'application/json' } } : {}),
    })
    answer = await response.text()
  } catch {
    throw unreachable()
  }
  try {
    answer = JSON.parse(answer as string)
  } catch {
    // A proxy with a lower limit than the server answers for itself.
    throw response.status === 413 ? tooLarge() : garbled()
  }
  if (!response.ok) throw errorOf(answer)
  return answer
}

export const callServer: Call = async (method, args, signal) => {
  // JSON has no undefined: an argument that was left out would arrive as null.
  const sent: unknown[] = [...args]
  while (sent.length > 0 && sent.at(-1) === undefined) sent.pop()
  return (await post(`/api/rpc/${method}`, JSON.stringify(sent), signal)) as never
}

export async function upload(path: string, file: File): Promise<unknown> {
  const form = new FormData()
  form.append('file', file, file.name)
  try {
    return await post(path, form)
  } catch (error) {
    // The server hangs up in the middle of a file over its limit, so its own answer never arrives.
    if (file.size > MAX_UPLOAD && error instanceof ApiError && error.code === 'network') throw new ApiError('invalid', 'Files can be up to 5 MB.')
    throw error
  }
}
