import type { ModelChoice, ModelOption, Run } from '@pageflow/shared'
import { useState } from 'react'
import { useModels } from '@/api/queries'
import { chooseModel, remembered, toChoice, usableOptions, type Options } from './models'

export interface Choice {
  /** Undefined while loading and when no model can be used. */
  model: ModelOption | undefined
  options: Options
  pick: (modelId: string) => void
  setOptions: (options: Options) => void
  /** What to send. Waits for the models when they aren't there yet. */
  resolve: () => Promise<ModelChoice>
}
/** The model for the next message: what was picked here, what the conversation used last, what this browser used last, or the default. */
export function useModelChoice(lastRun: Run | null | undefined): Choice {
  const models = useModels()
  const [picked, setPicked] = useState<string | null>(null)
  const [lastHere] = useState(remembered.model)
  const [changed, setChanged] = useState<Record<string, Options>>({})
  const choose = (list: ModelOption[] | undefined) => chooseModel(list, [picked, lastRun?.modelId, lastHere])
  const optionsOf = (id: string) => changed[id] ?? remembered.options(id)
  const model = choose(models.data)
  return {
    model,
    options: model ? usableOptions(model, optionsOf(model.id)) : { effort: null, fast: false },
    pick: (id) => {
      setPicked(id)
      remembered.setModel(id)
    },
    setOptions: (options) => {
      if (!model) return
      setChanged((now) => ({ ...now, [model.id]: options }))
      remembered.setOptions(model.id, options)
    },
    resolve: async () => {
      const usable = choose(models.data ?? (await models.refetch({ throwOnError: true })).data)
      // Without one the server says why.
      return usable ? toChoice(usable, optionsOf(usable.id)) : { modelId: lastRun?.modelId ?? '' }
    },
  }
}
