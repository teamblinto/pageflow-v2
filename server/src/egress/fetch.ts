import * as http from 'node:http'
import * as https from 'node:https'
import * as net from 'node:net'
import * as zlib from 'node:zlib'
import { EgressError, type EgressPolicy } from './policy'
import { resolveTarget, type Resolver, type Target } from './resolve'

export interface FetchOptions {
  policy: EgressPolicy
  /** Of the body after decompression. */
  maxBytes: number
  /** For all redirects together. */
  timeoutMs: number
  accept: string
  resolver?: Resolver | undefined
  signal?: AbortSignal | undefined
}
export interface FetchResult {
  url: string
  status: number
  contentType: string
  body: Buffer
}

const MAX_REDIRECTS = 5
const REDIRECTS = new Set([301, 302, 303, 307, 308])

function parse(input: string, base?: URL): URL {
  const url = URL.parse(input, base)
  if (!url) throw new EgressError('bad_url', 'This isn’t a full web address.')
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new EgressError('blocked', 'Only http and https addresses can be opened.')
  if (url.username || url.password) throw new EgressError('blocked', 'An address with a password can’t be opened.')
  return url
}

/** Like `fetch`, but every step is checked and connects to the address that was checked. No cookies, no credentials. */
export async function guardedFetch(input: string, o: FetchOptions): Promise<FetchResult> {
  const timeout = AbortSignal.timeout(o.timeoutMs)
  const signal = o.signal ? AbortSignal.any([timeout, o.signal]) : timeout
  let url = parse(input)
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const target = await resolveTarget(url.hostname, Number(url.port) || (url.protocol === 'https:' ? 443 : 80), o)
      signal.throwIfAborted()
      const response = await requestOnce(url, target, o, signal)
      if (!('location' in response)) return { url: url.href, ...response }
      url = parse(response.location, url)
    }
  } catch (err) {
    if (timeout.aborted) throw new EgressError('timeout', `${url.host} took too long to answer.`)
    throw err
  }
  throw new EgressError('too_many_redirects', `${url.host} redirects too often.`)
}

const DECODERS: Record<string, () => zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress> = { gzip: () => zlib.createGunzip(), 'x-gzip': () => zlib.createGunzip(), deflate: () => zlib.createInflate(), br: () => zlib.createBrotliDecompress() }

function requestOnce(url: URL, target: Target, o: FetchOptions, signal: AbortSignal): Promise<Omit<FetchResult, 'url'> | { location: string }> {
  const family = net.isIPv6(target.address) ? 6 : 4
  const pinned: net.LookupFunction = (_host, options, done) => (options.all ? done(null, [{ address: target.address, family }]) : done(null, target.address, family))
  return new Promise((resolve, reject) => {
    const fail = (err: EgressError) => {
      reject(err)
      req.destroy()
    }
    const broken = () => fail(new EgressError('connect_failed', `${url.host} couldn’t be reached.`))
    const tooLarge = () => fail(new EgressError('too_large', `${url.host} sent more than can be read.`))
    const req = (url.protocol === 'https:' ? https : http).request(
      {
        hostname: target.host,
        port: target.port,
        path: `${url.pathname}${url.search}`,
        headers: { host: url.host, accept: o.accept, 'accept-encoding': 'gzip, deflate, br', 'user-agent': 'Mozilla/5.0 (compatible; Pageflow/1.0)' },
        agent: false,
        lookup: pinned,
        signal,
        // The certificate still has to be for the name, not the address.
        ...(net.isIP(target.host) ? {} : { servername: target.host }),
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (REDIRECTS.has(status) && res.headers.location !== undefined) {
          resolve({ location: res.headers.location })
          return void req.destroy()
        }
        const encoding = (res.headers['content-encoding'] ?? 'identity').trim().toLowerCase()
        if (encoding === 'identity' && Number(res.headers['content-length']) > o.maxBytes) return tooLarge()
        if (encoding !== 'identity' && !DECODERS[encoding]) return broken()
        const decoder = DECODERS[encoding]?.()
        const stream = decoder ? res.pipe(decoder) : res
        const chunks: Buffer[] = []
        let size = 0
        stream.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > o.maxBytes) {
            // A small compressed body can unpack to gigabytes.
            decoder?.destroy()
            return tooLarge()
          }
          chunks.push(chunk)
        })
        stream.on('end', () => resolve({ status, contentType: res.headers['content-type'] ?? '', body: Buffer.concat(chunks) }))
        stream.on('error', broken)
        res.on('error', broken)
      },
    )
    req.on('error', broken)
    req.end()
  })
}
