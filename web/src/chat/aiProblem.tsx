import type { AiConnection, AiLimits, Run } from '@pageflow/shared'
import { useConnections, useLimits, useMe, useMembers, useModels, useWorkspace } from '@/api/queries'
import { LinkButton } from '@/ui/Button'
import { Notice } from '@/ui/Feedback'
import { isModel } from './models'

/** The connection closest to working explains the most. */
const ORDER: AiConnection['status'][] = ['limited', 'expired', 'disconnected']

const resetTime = (iso: string) => {
  const date = new Date(iso)
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === new Date().toDateString()) return time
  const thisWeek = date.getTime() - Date.now() < 6 * 86_400_000
  return `${time} on ${date.toLocaleDateString('en-GB', thisWeek ? { weekday: 'long' } : { day: 'numeric', month: 'long' })}`
}
/** The allowance that closes the plan. With several, the one that keeps the plan closed longest. */
const usedUp = (limits: AiLimits | undefined) =>
  limits?.windows
    .filter((w) => w.planWide && w.usedPercent >= 100 && (!w.resetsAt || Date.parse(w.resetsAt) > Date.now()))
    .sort((a, b) => (b.resetsAt ?? '').localeCompare(a.resetsAt ?? ''))[0]

export interface AiProblem {
  message: string
  /** Label of the link to Settings, when the reader can fix it there. */
  fix: string | null
}
const useOwnerName = () => useMembers().data?.find((m) => m.role === 'owner')?.name ?? 'the owner'

/** Says what is wrong with a connection that doesn't work and who can change that. */
export function useExplain(): (connection: AiConnection) => AiProblem {
  const isOwner = useMe().data?.role === 'owner'
  const limits = useLimits().data
  const owner = useOwnerName()
  return ({ provider, name, status, resetsAt }) => {
    if (status === 'limited') {
      const window = usedUp(limits?.find((l) => l.provider === provider))
      const reset = resetsAt ?? window?.resetsAt
      return { message: `The ${name} plan limit is reached${window ? ` (${window.label})` : ''}. ${reset ? `It resets at ${resetTime(reset)}.` : `${name} didn’t report when it resets.`}`, fix: null }
    }
    if (status === 'expired') return { message: `The ${name} sign-in has expired.${isOwner ? '' : ` Ask ${owner} to reconnect it.`}`, fix: isOwner ? 'Reconnect' : null }
    return { message: `${name} isn’t connected.${isOwner ? '' : ` Ask ${owner} to connect it.`}`, fix: isOwner ? `Connect ${name}` : null }
  }
}

/** Why this member can't start AI work now and who can change that, or null. Any model that works will do. */
export const useAiProblem = () => useProblem(null)

/** The same for the model that a stopped reply used. */
export function useRunProblem(run: Run | null | undefined): AiProblem | null {
  const model = useModels().data?.find(isModel(run?.modelId))
  return useProblem(model && !model.available ? model.provider : null)
}

/** `provider` is null when any of them will do. */
function useProblem(provider: string | null): AiProblem | null {
  const isOwner = useMe().data?.role === 'owner'
  const models = useModels().data
  const all = useConnections().data
  const workspace = useWorkspace().data
  const owner = useOwnerName()
  const explain = useExplain()
  if (!models || !all || !workspace) return null
  if (!isOwner && !workspace.membersCanUseAi) return { message: `AI is turned off for members. Ask ${owner} to turn it on.`, fix: null }
  if (provider === null && models.some((m) => m.available)) return null

  const connections = provider === null ? all : all.filter((c) => c.provider === provider)
  const connection = ORDER.flatMap((status) => connections.filter((c) => c.status === status))[0]
  // The answers arrive one by one. Connected without a model means one is out of date.
  if (!connection || connections.some((c) => c.status === 'connected')) return null
  return explain(connection)
}

/** `children` says what still works. */
export const AiNotice = ({ problem, id, children }: { problem: AiProblem; id?: string; children?: string }) => (
  <Notice tone="warning" action={problem.fix && <LinkButton to="/settings/ai" size="sm">{problem.fix}</LinkButton>}>
    <span id={id}>{problem.message}{children && ` ${children}`}</span>
  </Notice>
)
