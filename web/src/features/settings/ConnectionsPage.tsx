import type { FigmaConnection } from '@pageflow/shared'
import { useState } from 'react'
import { api } from '@/api'
import { useAction, useFigma } from '@/api/queries'
import { Button } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { Loaded, Status, Time, type Tone } from '@/ui/Feedback'
import { FigmaDialog } from './FigmaDialog'
import { RowsSkeleton } from './RowsSkeleton'
import { Section } from './Section'
import css from './settings.module.css'

const statuses: Record<FigmaConnection['status'], { label: string; tone: Tone; action: string }> = {
  connected: { label: 'Connected', tone: 'success', action: 'Disconnect' },
  disconnected: { label: 'Not connected', tone: 'neutral', action: 'Connect' },
  expired: { label: 'Sign-in expired', tone: 'danger', action: 'Reconnect' },
}

export default function ConnectionsPage() {
  const figma = useFigma()
  return (
    <div className={css.sections}>
      <Section title="Your connections" text="Only you can use these accounts. The AI uses them in chats and builds that you start.">
        <Loaded query={figma} loading={<RowsSkeleton count={1} />}>
          {(connection) => <Figma connection={connection} />}
        </Loaded>
      </Section>
    </div>
  )
}

function Figma({ connection: { status, account, connectedAt } }: { connection: FigmaConnection }) {
  const { label, tone, action } = statuses[status]
  const confirm = useConfirm()
  const [signIn, setSignIn] = useState<string | null>(null)
  const connect = useAction(api.figma.connect, { onSuccess: ({ url }) => setSignIn(url) })
  const disconnect = useAction(api.figma.disconnect, { success: 'Figma is disconnected' })
  const askDisconnect = async () => {
    const ok = await confirm({ title: 'Disconnect Figma?', body: 'The AI can’t open your Figma files until you connect again. What it has already read stays in your conversations.', confirmLabel: 'Disconnect', danger: true })
    if (ok) disconnect.mutate()
  }
  return (
    <>
      <ul className={css.rows}>
        <li className={css.row}>
          <div className={css.rowMain}>
            <div className={css.rowHead}>
              <h3>Figma</h3>
              <Status tone={tone}>{label}</Status>
            </div>
            <p className={css.rowText}>
              {connectedAt ? (
                <>
                  {account && `${account}, `}connected <Time iso={connectedAt} />
                </>
              ) : (
                'Lets the AI read designs you link to'
              )}
            </p>
            {status === 'expired' && <p className={css.rowNote}>Reconnect to use your Figma files again.</p>}
          </div>
          <div className={css.rowAction}>
            {/* One button that changes its job, so focus survives a change of state. */}
            <Button
              size="sm"
              variant={status === 'connected' ? 'ghost' : 'secondary'}
              aria-label={`${action} Figma`}
              loading={connect.isPending || disconnect.isPending}
              onClick={() => (status === 'connected' ? void askDisconnect() : connect.mutate())}
            >
              {action}
            </Button>
            {status === 'expired' && (
              <Button size="sm" variant="ghost" aria-label="Disconnect Figma" onClick={() => void askDisconnect()}>
                Disconnect
              </Button>
            )}
          </div>
        </li>
      </ul>
      <div className={css.notes}>
        <p>Paste a link to a Figma design in a message. The AI can then read that file’s text, layout, colours and pictures. It can’t change anything in Figma, and it only opens files you link to and can open yourself. In a project, everyone in the workspace can see what it found.</p>
        <p>Figma works with Claude models, not with Codex.</p>
        <p>Figma limits how often apps can read. The limit depends on your plan and seat, and is low for free and view-only seats.</p>
      </div>
      {signIn && <FigmaDialog initial={signIn} connected={status === 'connected'} onClose={() => setSignIn(null)} />}
    </>
  )
}
