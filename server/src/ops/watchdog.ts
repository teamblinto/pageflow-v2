import { Worker } from 'node:worker_threads'
import type { Db } from '../db'
import type { Logger } from '../log'
import { nowIso } from '../util'

/**
 * Ported from bitz. Docker restarts a process that exits, not one that hangs, so the
 * process ends itself when its event loop stalls or the database can't be written.
 * A stalled thread can't notice its own stall, so a worker watches its heartbeat.
 */
const WORKER = `
const { workerData } = require('node:worker_threads')
const beat = new Int32Array(workerData.buffer)
setInterval(() => {
  const now = Math.floor((Date.now() - workerData.start) / 1000)
  const silent = now - Atomics.load(beat, 0)
  if (silent > workerData.limit) {
    process.stderr.write(JSON.stringify({ t: new Date().toISOString(), level: 'error', msg: 'event loop stalled, exiting', seconds: silent }) + '\\n')
    process.kill(process.pid, 'SIGKILL')
  }
}, 5000)`

export function startWatchdog(o: { db: Db; log: Logger; stallSeconds?: number; probeMs?: number; exit?: () => void }): () => void {
  const start = Date.now()
  const buffer = new SharedArrayBuffer(4)
  const beat = new Int32Array(buffer)
  const heartbeat = setInterval(() => Atomics.store(beat, 0, Math.floor((Date.now() - start) / 1000)), 1000).unref()
  const worker = new Worker(WORKER, { eval: true, workerData: { buffer, start, limit: o.stallSeconds ?? 60 } })
  worker.unref()
  worker.on('error', (err) => o.log.error('watchdog failed', { err }))

  let failures = 0
  const probe = setInterval(() => {
    try {
      o.db.setSetting('meta.heartbeat', nowIso())
      failures = 0
    } catch (err) {
      failures++
      o.log.error('the database can’t be written', { err, failures })
      if (failures >= 3) (o.exit ?? (() => process.exit(1)))()
    }
  }, o.probeMs ?? 60_000).unref()

  return () => {
    clearInterval(heartbeat)
    clearInterval(probe)
    void worker.terminate()
  }
}
