import { humanize, type ModelChoice, type ModelOption } from '@pageflow/shared'

/** Older conversations, and choices made before the list was read, can have another id of the same model. */
export const isModel = (id: string | null | undefined) => (m: ModelOption) => m.id === id || (m.alias !== undefined && m.alias === id)

/** The first wanted model that can run, otherwise the default, otherwise any that can. A model that no longer exists is skipped. */
export function chooseModel(models: ModelOption[] | undefined, wanted: (string | null | undefined)[]): ModelOption | undefined {
  const usable = models?.filter((m) => m.available)
  return wanted.flatMap((id) => usable?.find(isModel(id)) ?? [])[0] ?? usable?.find((m) => m.isDefault) ?? usable?.[0]
}

/** Providers add words of their own, so one we don't know is only made readable. */
export const effortLabel = (effort: string) => (effort === 'xhigh' ? 'Extra high' : humanize(effort))

/** The list says whose model it is, so the button doesn't have to. */
export const shortLabel = (label: string, provider = '') => (provider && label.startsWith(`${provider} `) ? label.slice(provider.length + 1) : label)

export interface Options {
  /** Null is the model's default. */
  effort: string | null
  fast: boolean
}
/** Leaves out what this model doesn't offer. */
export const usableOptions = (model: ModelOption, { effort, fast }: Options): Options => ({
  effort: effort !== null && effort !== model.defaultEffort && model.efforts.includes(effort) ? effort : null,
  fast: fast && model.fastMode,
})
export const toChoice = (model: ModelOption, options: Options): ModelChoice => {
  const { effort, fast } = usableOptions(model, options)
  return { modelId: model.id, ...(effort && { effort }), ...(fast && { fast }) }
}

// ── What this browser used last ───────────────────────────────────────────
const MODEL = 'pf-model'
const OPTIONS = 'pf-model-options'

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}
function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage is full or blocked. The choice still holds on this screen.
  }
}
const all = () => {
  const stored = read(OPTIONS)
  return stored && typeof stored === 'object' ? (stored as Record<string, Partial<Options> | null>) : {}
}
export const remembered = {
  model: () => {
    const id = read(MODEL)
    return typeof id === 'string' ? id : null
  },
  setModel: (id: string) => write(MODEL, id),
  options: (id: string): Options => {
    const stored = all()[id]
    return { effort: typeof stored?.effort === 'string' ? stored.effort : null, fast: stored?.fast === true }
  },
  setOptions: (id: string, options: Options) => write(OPTIONS, { ...all(), [id]: options }),
}
