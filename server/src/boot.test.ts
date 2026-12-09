import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { tempDir, testConfig } from '../test/helpers'
import { Users } from './auth/users'
import { openData, start, type Running } from './boot'
import type { Config } from './config'
import type { Db } from './db'
import { silentLogger } from './log'
import { nowIso } from './util'

let dir: string
let remove: () => void
let running: Running[]
beforeEach(() => {
  ;({ dir, remove } = tempDir())
  running = []
})
afterEach(async () => {
  for (const r of running) await r.stop('test')
  remove()
})

const config = (port = 0) => testConfig(dir, { PAGEFLOW_PORT: String(port), PAGEFLOW_INBOX_PORT: '0' })
async function boot(c: Config): Promise<Running> {
  const r = await start(c, { providers: [], log: silentLogger })
  running.push(r)
  return r
}
const portOf = (server: Pick<Server, 'address'>) => (server.address() as AddressInfo).port
/** The state a run is in, without a server that looks after it. */
function addRun(db: Db, status: string): void {
  const at = nowIso()
  const { id: owner } = new Users(db).create({ name: 'Olive', email: 'olive@example.com', role: 'owner' })
  db.insert('threads', { id: 'th', kind: 'chat', owner_id: owner, title: '', created_at: at, updated_at: at })
  db.insert('runs', { id: 'run', thread_id: 'th', kind: 'chat', status, model_id: 'test', started_by: owner, started_at: at })
}
const statusOf = (db: Db) => db.one<{ status: string }>('SELECT status FROM runs')?.status

it('refuses to start twice on the same data, and leaves the first server’s work alone', async () => {
  const first = await boot(config())
  const { db } = first.services
  addRun(db, 'running')
  await expect(start(config(), { providers: [], log: silentLogger })).rejects.toThrow('already running')
  expect(statusOf(db)).toBe('running')
  await first.stop('test')
  // Nothing is left that would keep the next one out.
  await boot(config())
})

it('changes nothing when the port is in use', async () => {
  const db = openData(config(), silentLogger)
  addRun(db, 'running')
  const other = createServer().listen(0, '127.0.0.1')
  await once(other, 'listening')
  await expect(start(config(portOf(other)), { providers: [], log: silentLogger })).rejects.toThrow('EADDRINUSE')
  other.close()
  expect([statusOf(db), db.setting('meta.clean')]).toEqual(['running', undefined])
  db.close()
  const next = await boot(config())
  expect(statusOf(next.services.db)).toBe('interrupted')
})

it('starts after a crash of the last server', async () => {
  const script = "const { DatabaseSync } = require('node:sqlite'); globalThis.lock = new DatabaseSync(process.argv[1]); lock.exec('BEGIN EXCLUSIVE'); console.log('locked'); setInterval(() => {}, 1000)"
  openData(config(), silentLogger).close()
  const child = spawn(process.execPath, ['-e', script, join(dir, 'data', 'server.lock')], { stdio: ['ignore', 'pipe', 'ignore'] })
  await once(child.stdout, 'data')
  await expect(start(config(), { providers: [], log: silentLogger })).rejects.toThrow('already running')
  child.kill('SIGKILL')
  await once(child, 'exit')
  const { server } = await boot(config())
  expect((await fetch(`http://127.0.0.1:${portOf(server)}/healthz`)).status).toBe(200)
})
