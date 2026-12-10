import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Config } from '../config'

/** Windows can take a moment to free the lock of a process that has just ended. */
const WAIT_MS = 1000
const SQLITE_BUSY = 5

/**
 * Makes this the only server on the data folder, or throws. The command line doesn't need it.
 * An empty SQLite database is the lock, because the system frees its lock when the process
 * ends, however it ends, and it also counts between containers that share a volume.
 */
export function lockData(config: Config): () => void {
  mkdirSync(config.dataDir, { recursive: true })
  const lock = new DatabaseSync(join(config.dataDir, 'server.lock'), { timeout: WAIT_MS })
  try {
    lock.exec('BEGIN EXCLUSIVE')
  } catch (e) {
    lock.close()
    if (((e as { errcode?: number }).errcode ?? 0) % 256 !== SQLITE_BUSY) throw e
    throw new Error(`Pageflow is already running with the data in ${config.dataDir}. Stop it first.`)
  }
  return () => lock.close()
}
