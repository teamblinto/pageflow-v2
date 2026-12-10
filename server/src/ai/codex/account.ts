import type { LimitWindow } from '@pageflow/shared'
import type { KnownModel } from '../contract'
import { json, list, number, text, type Json } from '../json'
import type { AppServer } from './appServer'

/** Offered until the account has said what it has. Codex then picks the model OpenAI recommends. */
export const FALLBACK: KnownModel[] = [{ id: 'codex-default', provider: 'codex', isDefault: false, label: 'Codex', description: 'Uses the ChatGPT subscription', efforts: [], defaultEffort: null, fastMode: false, more: false }]

/** Rows of `model/list`. Ported from bitz. */
export function codexModels(rows: unknown[]): KnownModel[] {
  const found = new Map<string, KnownModel>()
  for (const r of rows.map(json)) {
    const id = text(r['model']) || text(r['id'])
    if (!id || r['hidden'] === true || found.has(id)) continue
    // “Ultra” lets the model start sub-agents, which are turned off here.
    const efforts = list(r['supportedReasoningEfforts']).map((e) => text(json(e)['reasoningEffort'])).filter((e) => e && e !== 'ultra')
    const tiers = list(r['serviceTiers']).map(json)
    const fastTier = text((tiers.find((t) => /^(fast|priority)$/i.test(text(t['id']))) ?? tiers.find((t) => /fast/i.test(text(t['name']))))?.['id'])
    const isDefault = r['isDefault'] === true
    found.set(id, {
      id,
      provider: 'codex',
      label: text(r['displayName']) || id,
      description: text(r['description']),
      isDefault,
      efforts,
      defaultEffort: efforts.find((e) => e === r['defaultReasoningEffort']) ?? efforts[0] ?? null,
      fastMode: fastTier !== '',
      more: false,
      ...(fastTier ? { fastTier } : {}),
      ...(isDefault ? { alias: 'codex-default' } : {}),
    })
  }
  return [...found.values()]
}

export async function readModels(server: AppServer): Promise<KnownModel[]> {
  const rows: unknown[] = []
  let cursor: unknown = null
  do {
    const page = await server.request('model/list', { cursor, limit: 100 })
    rows.push(...list(page['data']))
    cursor = page['nextCursor'] ?? null
  } while (cursor !== null)
  return codexModels(rows)
}

/** An update only has what changed. Whether a limit is reached is always in it. */
export const mergeLimits = (known: Json, update: Json): Json => ({ ...known, ...Object.fromEntries(Object.entries(update).filter(([, v]) => v !== null && v !== undefined)), rateLimitReachedType: update['rateLimitReachedType'] ?? null })

const DAY_MINS = 24 * 60
const isoTime = (seconds: unknown) => (typeof seconds === 'number' && seconds > 0 ? new Date(seconds * 1000).toISOString() : null)
const percent = (n: number) => Math.min(100, Math.max(0, n))

/** A snapshot of `account/rateLimits`. A window without a number isn't shown. */
export function codexLimits(limits: Json): LimitWindow[] {
  const windows = (['primary', 'secondary'] as const).flatMap((id): LimitWindow[] => {
    const w = json(limits[id])
    if (typeof w['usedPercent'] !== 'number') return []
    const mins = number(w['windowDurationMins']) || (id === 'primary' ? 1 : 7 * DAY_MINS)
    return [{ id, label: mins >= 28 * DAY_MINS ? 'Monthly' : mins >= 7 * DAY_MINS ? 'Weekly' : 'Session', usedPercent: percent(w['usedPercent']), resetsAt: isoTime(w['resetsAt']), planWide: true }]
  })
  const own = json(limits['individualLimit'])
  if (typeof own['remainingPercent'] === 'number' && own['limit'] !== 'unlimited') windows.push({ id: 'spend', label: 'Monthly spend', usedPercent: percent(100 - own['remainingPercent']), resetsAt: isoTime(own['resetsAt']), planWide: false })
  return windows
}
