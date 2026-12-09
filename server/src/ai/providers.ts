import { ApiError, type ModelOption, type ProviderId } from '@pageflow/shared'
import type { Db } from '../db'
import type { Actor } from '../http/context'
import { workspaceSettings } from '../members/settings'
import { DAY } from '../util'
import type { AiProvider } from './contract'

/** In UTC, because the server doesn't know where the reader is. */
function resetText(resetsAt: string | null): string {
  if (!resetsAt) return 'later'
  const at = new Date(resetsAt)
  const time = `at ${at.toISOString().slice(11, 16)} UTC`
  return at.getTime() - Date.now() < DAY ? time : `on ${at.toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long' })} ${time}`
}
export const limitError = (name: string, resetsAt: string | null) => new ApiError('ai_limit', `The ${name} plan limit is reached. It resets ${resetText(resetsAt)}.`)
export const expiredError = (name: string) => new ApiError('ai_unavailable', `The ${name} sign-in has expired. Reconnect it in Settings.`)
export const turnedOff = () => new ApiError('ai_unavailable', 'The owner has turned off AI for members.')

/** The AI subscriptions of this workspace and who may use them. */
export class Providers {
  constructor(
    readonly all: readonly AiProvider[],
    private readonly db: Db,
  ) {}

  get(id: ProviderId): AiProvider {
    const provider = this.all.find((p) => p.id === id)
    if (!provider) throw new ApiError('not_found', 'This AI service isn’t set up on this server.')
    return provider
  }
  forModel(modelId: string): AiProvider {
    const provider = this.all.find((p) => p.models().some((m) => m.id === modelId))
    if (!provider) throw new ApiError('ai_unavailable', 'This model isn’t available. Choose another one.')
    return provider
  }
  allowed(actor: Pick<Actor, 'role'>): boolean {
    return actor.role === 'owner' || workspaceSettings(this.db).membersCanUseAi
  }
  models(actor: Actor): ModelOption[] {
    const allowed = this.allowed(actor)
    return this.all.flatMap((p) => p.models().map((m) => ({ ...m, available: allowed && p.connection().status === 'connected' })))
  }
  /** For runs nobody picks a model for: the default, or else one that works. */
  defaultModel(): string {
    const models = this.all.flatMap((p) => p.models().map((m) => ({ ...m, works: p.connection().status === 'connected' })))
    const model = models.find((m) => m.isDefault && m.works) ?? models.find((m) => m.works) ?? models.find((m) => m.isDefault) ?? models[0]
    if (!model) throw new ApiError('ai_unavailable', 'AI isn’t set up on this server.')
    return model.id
  }
  /** Throws when this member can't start a run right now. */
  assertUsable(actor: Pick<Actor, 'role'>, modelId: string): AiProvider {
    if (!this.allowed(actor)) throw turnedOff()
    const provider = this.forModel(modelId)
    const { status, resetsAt } = provider.connection()
    if (status === 'expired') throw expiredError(provider.name)
    if (status === 'limited') throw limitError(provider.name, resetsAt)
    if (status !== 'connected') throw new ApiError('ai_unavailable', `${provider.name} isn’t connected. The owner can connect it in Settings.`)
    return provider
  }
}
