import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AiProvider } from './contract'
import type { AiStore } from './store'

/** Every thread's own folder, where its CLI runs. */
export const runsDir = (homeDir: string) => join(homeDir, 'runs')

/** The CLIs keep a copy of every conversation. `keep` is what still exists here. */
export interface Kept {
  threadIds: readonly string[]
  sessionIds: readonly string[]
}
export type CliProvider = AiProvider & { deleteSessions: (keep: Kept) => Promise<void> }

/** Removes what deleted chats and purged projects left on disk. */
export async function cleanUp(homeDir: string, store: AiStore, providers: readonly CliProvider[]): Promise<void> {
  const dir = runsDir(homeDir)
  const names = await readdir(dir).catch(() => [])
  for (const id of names) if (!store.exists(id)) await rm(join(dir, id), { recursive: true, force: true, maxRetries: 3 })
  for (const provider of providers) await provider.deleteSessions(store.kept(provider.id))
}
