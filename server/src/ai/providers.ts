import { ApiError, type ModelOption, type ProviderId } from '@pageflow/shared'
import type { Db } from '../db'
import type { Actor } from '../http/context'
import { workspaceSettings } from '../members/settings'
import type { AiProvider, KnownModel } from './contract'

/*
 * These are stored with the run and read by anyone in the conversation, also much later. So they
 * don't say when a limit resets or where to reconnect: the app knows that, in the reader's own
 * time and for the reader's role, and shows it next to them.
 */
export const SAVED = 'Everything done so far is saved.'
type When = 'before' | 'during'
export const limitError = (name: string, when: When) =>
  new ApiError('ai_limit', when === 'during' ? `The ${name} plan limit was reached during this reply. ${SAVED} You can go on when the limit resets.` : `The ${name} plan limit is reached. You can use ${name} again when the limit resets.`)
export const expiredError = (name: string, when: When) =>
  new ApiError('ai_unavailable', when === 'during' ? `The ${name} sign-in expired during this reply. ${SAVED} You can go on once it is reconnected.` : `The ${name} sign-in has expired. You can use ${name} again once it is reconnected.`)
export const modelLimitError = (name: string) => new ApiError('ai_limit', `The ${name} plan limit for this model is reached. ${SAVED} Choose another model to go on.`)
export const billingError = (name: string) => new ApiError('ai_unavailable', `${name} isn’t signed in with a subscription, so it can’t be used. ${SAVED} You can go on once it is reconnected with one.`)
export const turnedOff = () => new ApiError('ai_unavailable', 'The owner has turned off AI for members.')

const isModel = (id: string) => (m: KnownModel) => m.id === id || m.alias === id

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
    const provider = this.all.find((p) => p.models().some(isModel(modelId)))
    if (!provider) throw new ApiError('ai_unavailable', 'This model isn’t available. Choose another one.')
    return provider
  }
  allowed(actor: Pick<Actor, 'role'>): boolean {
    return actor.role === 'owner' || workspaceSettings(this.db).membersCanUseAi
  }
  models(actor: Actor): ModelOption[] {
    const allowed = this.allowed(actor)
    return this.all.flatMap((p) => {
      const { status } = p.connection()
      return status === 'disconnected' ? [] : p.models().map(({ fastTier: _, ...m }) => ({ ...m, available: allowed && status === 'connected' }))
    })
  }
  /** For runs nobody picks a model for: the default, or else one that works. */
  defaultModel(): string {
    const models = this.all.flatMap((p) => p.models().map((m) => ({ ...m, works: p.connection().status === 'connected' })))
    const model = models.find((m) => m.isDefault && m.works) ?? models.find((m) => m.works) ?? models.find((m) => m.isDefault) ?? models[0]
    if (!model) throw new ApiError('ai_unavailable', 'AI isn’t set up on this server.')
    return model.id
  }
  /** What a run works with: what was asked for, as far as the model offers it. Throws when this member can't start one. */
  choose(actor: Pick<Actor, 'role'>, want: { modelId: string; effort?: string | null | undefined; fast?: boolean | undefined }): { provider: AiProvider; modelId: string; effort: string | null; fast: boolean } {
    const provider = this.assertUsable(actor, want.modelId)
    const model = provider.models().find(isModel(want.modelId))!
    return { provider, modelId: model.id, effort: model.efforts.find((e) => e === want.effort) ?? model.defaultEffort, fast: want.fast === true && model.fastMode }
  }
  /** Throws when this member can't start a run right now. */
  assertUsable(actor: Pick<Actor, 'role'>, modelId: string): AiProvider {
    if (!this.allowed(actor)) throw turnedOff()
    const provider = this.forModel(modelId)
    const { status } = provider.connection()
    if (status === 'expired') throw expiredError(provider.name, 'before')
    if (status === 'limited') throw limitError(provider.name, 'before')
    if (status !== 'connected') throw new ApiError('ai_unavailable', `${provider.name} isn’t connected. The owner can connect it in Settings.`)
    return provider
  }
}
