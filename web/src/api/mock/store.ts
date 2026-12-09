import type { ChangeEvent } from '@pageflow/shared'
import { SCHEMA, type Db } from './db'
import { createSeed } from './seed'

/**
 * Keeps the mock database in IndexedDB so edits survive a refresh and every tab
 * (builder, public form, published page) sees the same data.
 */
const DB_NAME = 'pageflow-mock'
const STORE = 'kv'
const KEY = 'db'

let memory: Db | null = null
const hasIdb = typeof indexedDB !== 'undefined'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB failed to open'))
  })
}
let connection: Promise<IDBDatabase> | null = null

async function idb<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  connection ??= open()
  const db = await connection
  return new Promise((resolve, reject) => {
    const request = run(db.transaction(STORE, mode).objectStore(STORE))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

async function load(): Promise<Db> {
  const stored = hasIdb ? ((await idb('readonly', (s) => s.get(KEY))) as Db | undefined) : memory
  if (stored?.schema === SCHEMA) return stored
  const seed = createSeed()
  await save(seed)
  return seed
}
async function save(db: Db): Promise<void> {
  if (hasIdb) await idb('readwrite', (s) => s.put(db, KEY))
  else memory = structuredClone(db)
}

let queue: Promise<unknown> = Promise.resolve()
function exclusive<T>(run: () => Promise<T>): Promise<T> {
  if (typeof navigator !== 'undefined' && 'locks' in navigator) {
    return navigator.locks.request('pageflow-mock-db', run)
  }
  const next = queue.then(run, run)
  queue = next.catch(() => undefined)
  return next
}

const listeners = new Set<(event: ChangeEvent) => void>()
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('pageflow-mock') : null
channel?.addEventListener('message', (e: MessageEvent<ChangeEvent>) => listeners.forEach((fn) => fn(e.data)))

export function emit(...events: ChangeEvent[]): void {
  for (const event of events) {
    listeners.forEach((fn) => fn(event))
    channel?.postMessage(event)
  }
}
export function onChange(listener: (event: ChangeEvent) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function read<T>(fn: (db: Db) => T): Promise<T> {
  return exclusive(async () => fn(await load()))
}

/** Runs `fn` against the latest data and stores the result. Nothing is kept if it throws. */
export function write<T>(fn: (db: Db) => T, ...events: ChangeEvent[]): Promise<T> {
  return exclusive(async () => {
    const db = structuredClone(await load())
    const result = fn(db)
    await save(db)
    emit(...events)
    return structuredClone(result)
  })
}

export async function resetStore(): Promise<void> {
  await exclusive(() => save(createSeed()))
}
