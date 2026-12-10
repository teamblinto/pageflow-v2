import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { createLogger } from '../log'
import { errorText } from '../util'
import { removeOldProfiles, RenderPool } from './chromium'
import { findChromium } from './find'
import { createRenderServer } from './service'

/**
 * The renderer: a separate process that runs template code in Chromium. It knows nothing
 * but these settings, and must never import the app's configuration or database.
 *
 * - RENDERER_PORT (4320) and RENDERER_HOST (127.0.0.1)
 * - RENDERER_TOKEN_FILE, or RENDERER_TOKEN: what callers must send. Required.
 * - RENDERER_CHROMIUM_PATH: the browser, when it isn't in a usual place.
 * - RENDERER_SANDBOX=off: starts Chromium without its own sandbox. Only for a container
 *   that is locked down itself and in which that sandbox can't start.
 */
const env = process.env
const log = createLogger({ base: { from: 'renderer' }, level: env['RENDERER_DEBUG'] === 'on' ? 'debug' : 'info' })

async function main(): Promise<void> {
  const file = env['RENDERER_TOKEN_FILE']?.trim()
  const token = file ? readFileSync(file, 'utf8').trim() : (env['RENDERER_TOKEN'] ?? '')
  if (token.length < 32) throw new Error('RENDERER_TOKEN_FILE must name a file with at least 32 characters.')
  const executablePath = findChromium(env['RENDERER_CHROMIUM_PATH']?.trim() || null)
  if (!executablePath) throw new Error('No Chrome, Chromium or Edge was found. Install one, or set RENDERER_CHROMIUM_PATH.')
  const pool = new RenderPool({ executablePath, sandbox: env['RENDERER_SANDBOX'] !== 'off', log })
  const server = createRenderServer({ pool, token, log })

  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    server.close()
    server.closeAllConnections()
    void pool.close().finally(() => process.exit(0))
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  // Started by the server: ends with it, also when the server is killed.
  process.once('disconnect', stop)

  await removeOldProfiles()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(Number(env['RENDERER_PORT'] ?? 4320), env['RENDERER_HOST']?.trim() || '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  log.info('renderer ready', { port, browser: executablePath })
  process.send?.({ port })
}

main().catch((e: unknown) => {
  log.error('the renderer can’t start', { reason: errorText(e) })
  process.exit(1)
})
