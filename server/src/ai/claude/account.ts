import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { query, type SDKUserMessage, type SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import type { LimitWindow } from '@pageflow/shared'
import type { Found } from '../catalog'
import type { KnownModel } from '../contract'
import { json, list, text, type Json } from '../json'

const PROBE_MS = 60_000
const USAGE_MS = 10_000
const EXIT_MS = 3000

/**
 * Asks Claude Code what the account offers and how much of it is used. The prompt never says
 * anything, so no model runs. Ported from bitz, after T3 Code's ClaudeProvider.ts (MIT License,
 * Copyright (c) T3 Tools Inc.).
 */
export async function askClaude(o: { claudePath: string; env: Record<string, string>; cwd: string; signal: AbortSignal }): Promise<Found> {
  mkdirSync(o.cwd, { recursive: true })
  const stopped = Promise.withResolvers<never>()
  stopped.promise.catch(() => undefined)
  const stop = () => stopped.reject(new Error('Claude Code didn’t answer in time'))
  if (o.signal.aborted) throw new Error('The server is stopping')
  o.signal.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, PROBE_MS)
  const ended = Promise.withResolvers<void>()
  const exited = Promise.withResolvers<void>()
  let child: ChildProcess | null = null
  // eslint-disable-next-line require-yield -- it only keeps the input open
  async function* nothing(): AsyncGenerator<SDKUserMessage> {
    await ended.promise
  }
  // The CLI counts usage as traffic it can do without. Telemetry and updates have switches of their own.
  const { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: _, ...env } = o.env
  const running = query({
    prompt: nothing(),
    options: {
      pathToClaudeCodeExecutable: o.claudePath,
      env,
      cwd: o.cwd,
      tools: [],
      strictMcpConfig: true,
      settingSources: [],
      skills: [],
      plugins: [],
      persistSession: false,
      spawnClaudeCodeProcess: ({ command, args, cwd, env: childEnv, signal }: SpawnOptions) => {
        const started = spawn(command, args, { cwd, env: childEnv, signal, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
        started.on('error', () => started.pid === undefined && exited.resolve())
        started.on('close', () => exited.resolve())
        child = started
        return started
      },
    },
  })
  try {
    const { models, fast_mode_disabled_reason: noFast } = await Promise.race([running.initializationResult(), stopped.promise])
    return { models: claudeModels(models, !NO_FAST.has(noFast ?? '')), limits: await Promise.race([readLimits(running), stopped.promise]) }
  } finally {
    clearTimeout(timer)
    o.signal.removeEventListener('abort', stop)
    ended.resolve()
    running.close()
    if (child) {
      const killer = setTimeout(() => child?.kill('SIGKILL'), EXIT_MS)
      await exited.promise
      clearTimeout(killer)
    }
  }
}

/** The method is experimental: it can be gone or answer something else after an update. */
async function readLimits(running: object): Promise<Found['limits']> {
  const read = (running as { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (o: object) => Promise<unknown> }).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET
  if (typeof read !== 'function') return null
  const late = Promise.withResolvers<null>()
  const timer = setTimeout(() => late.resolve(null), USAGE_MS)
  try {
    return claudeLimits(await Promise.race([read.call(running, { skipBehaviors: true }), late.promise]))
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/** The account can't pay for fast mode. Other reasons are only for now. */
const NO_FAST = new Set(['free', 'extra_usage_disabled', 'not_first_party', 'disabled_by_env'])

/**
 * `default` only says which one is recommended. Models are kept by their full id, because a
 * short name such as `opus` means another model after an update.
 */
export function claudeModels(rows: unknown, canBeFast = true): KnownModel[] {
  const all = list(rows).map(json)
  const idOf = (r: Json) => text(r['resolvedModel']) || text(r['value'])
  const recommended = all.find((r) => r['value'] === 'default')
  const found = new Map<string, KnownModel>()
  // It comes last, so it only counts as a model when no other row is the same one.
  for (const r of [...all.filter((row) => row !== recommended), ...(recommended ? [recommended] : [])]) {
    const id = idOf(r)
    const name = text(r['displayName'])
    if (!id || id === 'default' || !name || found.has(id)) continue
    // “Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok”
    const said = text(r['description']).split(' · ')
    const full = (r === recommended || said[0]?.startsWith(name) ? said.shift() : name) || id
    const efforts = list(r['supportedEffortLevels']).map(text).filter(Boolean)
    found.set(id, {
      id,
      provider: 'claude',
      label: /^claude/i.test(full) ? full : `Claude ${full}`,
      description: said[0] ?? '',
      isDefault: recommended !== undefined && id === idOf(recommended),
      efforts,
      // What Claude Code itself uses where a model has it.
      defaultEffort: efforts.includes('high') ? 'high' : (efforts.at(-1) ?? null),
      fastMode: canBeFast && r['supportsFastMode'] === true,
      more: r['overflow'] === true,
      alias: `claude-${text(r['value']).replace(/\[.*\]$/, '')}`,
    })
  }
  return [...found.values()]
}

const WINDOWS: Record<string, string> = { five_hour: 'Session', seven_day: 'Weekly', seven_day_opus: 'Weekly · Opus', seven_day_sonnet: 'Weekly · Sonnet' }
/** These stop everything. */
const PLAN = new Set(['five_hour', 'seven_day'])
/** Only these models are used up, the others go on. */
const MODEL_LIMITS = new Set(['seven_day_opus', 'seven_day_sonnet', 'seven_day_overage_included'])

const isoTime = (v: unknown): string | null => {
  const ms = typeof v === 'number' ? v * 1000 : typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null
}
const used = (percent: number) => Math.min(100, Math.max(0, percent))

/** The answer to the CLI's `/usage`. A window without a number isn't shown. */
export function claudeLimits(raw: unknown): Found['limits'] {
  const answer = json(raw)
  if (answer['rate_limits_available'] === false) return 'unsupported'
  if (!answer['rate_limits']) return null
  const limits = json(answer['rate_limits'])
  const extra = json(limits['extra_usage'])
  const rows: [string, string, Json][] = [
    ...Object.entries(WINDOWS).map(([id, label]): [string, string, Json] => [id, label, json(limits[id])]),
    ...list(limits['model_scoped']).map(json).map((w): [string, string, Json] => [`seven_day_${text(w['display_name']).toLowerCase()}`, `Weekly · ${text(w['display_name'])}`, w]),
    ...(extra['is_enabled'] === true ? [['extra_usage', 'Monthly extra usage', extra] satisfies [string, string, Json]] : []),
  ]
  const windows = new Map<string, LimitWindow>()
  for (const [id, label, w] of rows) if (typeof w['utilization'] === 'number') windows.set(id, { id, label, usedPercent: used(w['utilization']), resetsAt: isoTime(w['resets_at']), planWide: PLAN.has(id) })
  return [...windows.values()]
}

/** What comes with a reply. Here the share is between 0 and 1. */
export function claudeLimitEvent(info: Json): LimitWindow[] {
  const own = typeof info['utilization'] === 'number' ? info : info['status'] === 'rejected' ? { ...info, utilization: 1 } : null
  const all = { ...json(info['unifiedWindows']), ...(own ? { [text(info['rateLimitType'])]: own } : {}) }
  return Object.entries(all).flatMap(([id, raw]) => {
    const w = json(raw)
    const label = WINDOWS[id]
    return label && typeof w['utilization'] === 'number' ? [{ id, label, usedPercent: used(Math.round(w['utilization'] * 100)), resetsAt: isoTime(w['resetsAt']), planWide: PLAN.has(id) }] : []
  })
}

/** Null while extra usage pays for what the plan no longer does. */
export function claudeRejection(info: Json): { resetsAt: string | null; modelOnly: boolean } | null {
  const paid = info['isUsingOverage'] === true || info['overageInUse'] === true || info['overageStatus'] === 'allowed' || info['overageStatus'] === 'allowed_warning'
  if (info['status'] !== 'rejected' || paid) return null
  return { resetsAt: isoTime(info['resetsAt']), modelOnly: info['errorCode'] === 'credits_required' || MODEL_LIMITS.has(text(info['rateLimitType'])) }
}
