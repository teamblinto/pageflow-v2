import type { AiConnection, ClaudeSignIn, CodexSignIn } from '@pageflow/shared'
import { useState } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { Status, Time, type Tone } from '@/ui/Feedback'
import { useToast } from '@/ui/Toast'
import { ClaudeDialog } from './ClaudeDialog'
import { CodexDialog } from './CodexDialog'
import css from './settings.module.css'
import type { Guard } from './useReauth'

const providers = {
  claude: { name: 'Claude', plan: 'Uses a Claude subscription' },
  codex: { name: 'Codex', plan: 'Uses a ChatGPT subscription' },
} as const
const statuses: Record<AiConnection['status'], { label: string; tone: Tone }> = {
  connected: { label: 'Connected', tone: 'success' },
  disconnected: { label: 'Not connected', tone: 'neutral' },
  expired: { label: 'Sign-in expired', tone: 'danger' },
  limited: { label: 'Plan limit reached', tone: 'warning' },
}
const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

interface ConnectionProps {
  connection: AiConnection
  /** Null for members, who only see the state. */
  guard: Guard | null
}
export function Connection({ connection, guard }: ConnectionProps) {
  const { provider, status, account, plan, resetsAt } = connection
  const { name } = providers[provider]
  const { label, tone } = statuses[status]
  return (
    <li className={css.row}>
      <div className={css.rowMain}>
        <div className={css.rowHead}>
          <h3>{name}</h3>
          <Status tone={tone}>{label}</Status>
        </div>
        <p className={css.rowText}>{guard && account ? [account, plan].filter(Boolean).join(', ') : providers[provider].plan}</p>
        {status === 'expired' && <p className={css.rowNote}>{guard ? `Reconnect to use ${name} again.` : `The owner needs to reconnect ${name}.`}</p>}
        {status === 'limited' && (
          <p className={css.rowNote}>
            {resetsAt ? (
              <>
                Works again <Time iso={resetsAt} />, at {clock(resetsAt)}.
              </>
            ) : (
              'Works again when the plan resets.'
            )}
          </p>
        )}
      </div>
      {guard && <ConnectionActions connection={connection} guard={guard} />}
    </li>
  )
}

function ConnectionActions({ connection: { provider, status }, guard }: { connection: AiConnection; guard: Guard }) {
  const { name } = providers[provider]
  const needsSignIn = status === 'disconnected' || status === 'expired'
  const action = status === 'disconnected' ? 'Connect' : status === 'expired' ? 'Reconnect' : 'Disconnect'
  const confirm = useConfirm()
  const toast = useToast()
  const [claude, setClaude] = useState<ClaudeSignIn | null>(null)
  const [codex, setCodex] = useState<CodexSignIn | null>(null)
  const start = useAction(async () => {
    if (provider === 'claude') setClaude(await guard(api.ai.startClaudeSignIn))
    else setCodex(await guard(api.ai.startCodexSignIn))
  })
  const disconnect = useAction(() => guard(() => api.ai.disconnect(provider)), {
    onSuccess: (result) => {
      if (result !== null) toast({ message: `${name} is disconnected` })
    },
  })
  const askDisconnect = async () => {
    const ok = await confirm({
      title: `Disconnect ${name}?`,
      body: `No one can build or chat with ${name} until you connect it again. Forms, templates and published pages keep working.`,
      confirmLabel: 'Disconnect',
      danger: true,
    })
    if (ok) disconnect.mutate()
  }
  return (
    <div className={css.rowAction}>
      {/* One button that changes its job, so focus survives a change of state. */}
      <Button size="sm" variant={needsSignIn ? 'secondary' : 'ghost'} aria-label={`${action} ${name}`} loading={start.isPending || disconnect.isPending} onClick={() => (needsSignIn ? start.mutate() : void askDisconnect())}>
        {action}
      </Button>
      {status === 'expired' && (
        <Button size="sm" variant="ghost" aria-label={`Disconnect ${name}`} onClick={() => void askDisconnect()}>
          Disconnect
        </Button>
      )}
      {claude && <ClaudeDialog url={claude.url} guard={guard} onClose={() => setClaude(null)} />}
      {codex && <CodexDialog initial={codex} guard={guard} onClose={() => setCodex(null)} />}
    </div>
  )
}
