import type { AiConnection, ProviderId, Run } from '@pageflow/shared'
import { useConnections, useMe, useMembers, useModels, useWorkspace } from '@/api/queries'
import { LinkButton } from '@/ui/Button'
import { Notice } from '@/ui/Feedback'

const NAMES: Record<ProviderId, string> = { claude: 'Claude', codex: 'Codex' }
/** The connection closest to working explains the most. */
const ORDER: AiConnection['status'][] = ['limited', 'expired', 'disconnected']

const resetTime = (iso: string) => {
  const date = new Date(iso)
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return date.toDateString() === new Date().toDateString() ? time : `${time} on ${date.toLocaleDateString('en-GB', { weekday: 'long' })}`
}

export interface AiProblem {
  message: string
  /** Label of the link to Settings, when the reader can fix it there. */
  fix: string | null
}
/** Why this member can't start AI work now and who can change that, or null. A first build always uses Claude; a message can use any connected model. */
export const useAiProblem = (purpose: 'build' | 'message') => useProblem(purpose === 'build' ? 'claude' : 'any')

/** The same for a reply that stopped. It goes on with its own model, so another one doesn't help. */
export function useRunProblem(run: Run | null | undefined): AiProblem | null {
  const model = useModels().data?.find((m) => m.id === run?.modelId)
  return useProblem(model && !model.available ? model.provider : 'any')
}

function useProblem(needs: ProviderId | 'any'): AiProblem | null {
  const isOwner = useMe().data?.role === 'owner'
  const models = useModels().data
  const all = useConnections().data
  const workspace = useWorkspace().data
  const owner = useMembers().data?.find((m) => m.role === 'owner')?.name ?? 'the owner'
  if (!models || !all || !workspace) return null
  if (!isOwner && !workspace.membersCanUseAi) return { message: `AI is turned off for members. Ask ${owner} to turn it on.`, fix: null }
  if (needs === 'any' && models.some((m) => m.available)) return null

  const connections = needs === 'any' ? all : all.filter((c) => c.provider === needs)
  const connection = ORDER.flatMap((status) => connections.filter((c) => c.status === status))[0]
  // The answers arrive one by one. Connected without a model means one is out of date.
  if (!connection || connections.some((c) => c.status === 'connected')) return null
  const name = NAMES[connection.provider]
  if (connection.status === 'limited') return { message: `The ${name} plan limit is reached.${connection.resetsAt ? ` It resets at ${resetTime(connection.resetsAt)}.` : ''}`, fix: null }
  if (connection.status === 'expired') return { message: `The ${name} sign-in has expired.${isOwner ? '' : ` Ask ${owner} to reconnect it.`}`, fix: isOwner ? 'Reconnect' : null }
  return { message: `${name} isn’t connected.${isOwner ? '' : ` Ask ${owner} to connect it.`}`, fix: isOwner ? `Connect ${name}` : null }
}

/** `children` says what still works. */
export const AiNotice = ({ problem, id, children }: { problem: AiProblem; id?: string; children?: string }) => (
  <Notice tone="warning" action={problem.fix && <LinkButton to="/settings/ai" size="sm">{problem.fix}</LinkButton>}>
    <span id={id}>{problem.message}{children && ` ${children}`}</span>
  </Notice>
)
