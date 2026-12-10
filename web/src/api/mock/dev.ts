import { ApiError } from '@pageflow/shared'

/** Switches for reviewing states that a healthy mock would never show. */
export interface DevSettings {
  latency: 'instant' | 'normal' | 'slow'
  failures: 'off' | 'some' | 'all'
  /** What is going on with the first AI subscription. `unread`: its limits can't be read. */
  plan: 'normal' | 'low' | 'limited' | 'expired' | 'unread'
}
const KEY = 'pf-dev'
const defaults: DevSettings = { latency: 'normal', failures: 'off', plan: 'normal' }

export function getDev(): DevSettings {
  try {
    return { ...defaults, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<DevSettings>) }
  } catch {
    return defaults
  }
}
export function setDev(patch: Partial<DevSettings>): void {
  localStorage.setItem(KEY, JSON.stringify({ ...getDev(), ...patch }))
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Stands in for the network. */
export async function network(kind: 'read' | 'write'): Promise<void> {
  const { latency, failures } = getDev()
  const base = kind === 'read' ? 140 : 260
  if (latency !== 'instant') await sleep((base + Math.random() * 200) * (latency === 'slow' ? 8 : 1))
  if (failures === 'all' || (failures === 'some' && Math.random() < 0.3))
    throw new ApiError('network', 'Couldn’t reach the server. Check your connection and try again.')
}

/** AI pacing. */
export const pace = (ms: number) => {
  const { latency } = getDev()
  return sleep(latency === 'instant' ? Math.min(ms, 25) : latency === 'slow' ? ms * 2 : ms)
}
