import { mkdirSync } from 'node:fs'
import type { Server } from 'node:http'
import { createAdaptorServer } from '@hono/node-server'
import type { AiProvider } from './ai/contract'
import { loadConfig, type Config } from './config'
import { Db, migrate } from './db'
import { createApp } from './http/app'
import { createLogger, type Logger } from './log'
import { lockData } from './ops/lock'
import { startWatchdog } from './ops/watchdog'
import { createCore, createServices, type Services } from './services'
import { HOUR } from './util'
import { attachWebSocket } from './ws'

/** Opens the database and brings it up to date. The command line uses this too. */
export function openData(config: Config, log: Logger): Db {
  mkdirSync(config.dataDir, { recursive: true })
  mkdirSync(config.homeDir, { recursive: true, mode: 0o700 })
  const db = new Db(config.dbPath)
  migrate(db, { snapshotsDir: config.snapshotsDir, log })
  return db
}

export interface Running {
  services: Services
  server: Server
  stop: (reason: string) => Promise<void>
}

export async function start(config: Config = loadConfig(), o: { providers?: AiProvider[]; log?: Logger } = {}): Promise<Running> {
  const log = o.log ?? createLogger({ level: config.logLevel })
  // A second server fails here, before it can touch what the first one is working on.
  const unlock = lockData(config)
  const app = Promise.withResolvers<ReturnType<typeof createApp>>()
  // The port is taken first for the same reason. Whoever asks before everything is ready waits.
  const server = createAdaptorServer({ fetch: async (req, env) => (await app.promise).fetch(req, env) }) as Server
  let db: Db | undefined
  let services: Services | undefined
  try {
    await listen(server, config)
    db = openData(config, log)
    const cleanStart = db.setting<boolean>('meta.clean') ?? true
    if (!cleanStart) log.warn('the last run didn’t stop cleanly')
    db.setSetting('meta.clean', false)

    const s = (services = createServices(createCore({ config, log, db, cleanStart, providers: o.providers ?? null })))
    s.lifecycle.every('expired sessions', HOUR, () => void s.sessions.purgeExpired())
    await s.lifecycle.start()
    app.resolve(createApp(s))
  } catch (e) {
    server.close()
    server.closeAllConnections()
    await services?.lifecycle.stop()
    db?.close()
    unlock()
    throw e
  }
  return running({ config, log, db, services, server, unlock })
}

function listen(server: Server, { port, host }: Config): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
}

function running({ config, log, db, services, server, unlock }: { config: Config; log: Logger; db: Db; services: Services; server: Server; unlock: () => void }): Running {
  const ws = attachWebSocket(server, services)
  const stopWatchdog = config.production ? startWatchdog({ db, log }) : () => undefined
  log.info('ready', { app: config.app.origin, public: config.public.origin, private: config.private.origin, port: config.port, version: config.version })

  let stopping: Promise<void> | null = null
  const stop = (reason: string) =>
    (stopping ??= (async () => {
      log.info('stopping', { reason })
      server.close()
      await services.lifecycle.stop()
      stopWatchdog()
      await ws.close()
      server.closeAllConnections()
      db.setSetting('meta.clean', true)
      db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      db.close()
      unlock()
      log.info('stopped')
    })())
  return { services, server, stop }
}
