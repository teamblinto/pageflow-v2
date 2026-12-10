import type { FigmaConnection } from '@pageflow/shared'
import { useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { useAction, useFigma } from '@/api/queries'
import { Button } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { Loaded, Notice, Status, Time, type Tone } from '@/ui/Feedback'
import { Field, Input } from '@/ui/Field'
import formCss from '../auth/form.module.css'
import { useFieldErrors } from '../auth/useFieldErrors'
import { RowsSkeleton } from './RowsSkeleton'
import { Section } from './Section'
import css from './settings.module.css'

const statuses: Record<FigmaConnection['status'], { label: string; tone: Tone; action: string }> = {
  connected: { label: 'Connected', tone: 'success', action: 'Disconnect' },
  disconnected: { label: 'Not connected', tone: 'neutral', action: 'Connect' },
  expired: { label: 'Sign-in expired', tone: 'danger', action: 'Reconnect' },
}
/** What the server puts in the address after a sign-in that didn't work. */
const PROBLEMS: Record<string, string> = {
  cancelled: 'Connecting Figma was cancelled.',
  expired: 'Connecting Figma took too long, or was finished in another browser. Try again.',
  failed: 'Figma didn’t complete the sign-in. Try again. If you use your own Figma app, check its client ID, secret and redirect address.',
}

/** `outcome` is how the member came back from Figma. */
export default function ConnectionsPage({ outcome }: { outcome: string | null }) {
  const figma = useFigma()
  return (
    <div className={css.sections}>
      <Section title="Your connections" text="Only you can use these accounts. The AI uses them in chats and builds that you start.">
        <Loaded query={figma} loading={<RowsSkeleton count={1} />}>
          {(connection) => <Figma connection={connection} problem={outcome ? (PROBLEMS[outcome] ?? null) : null} />}
        </Loaded>
      </Section>
    </div>
  )
}

function Figma({ connection: { status, account, connectedAt }, problem }: { connection: FigmaConnection; problem: string | null }) {
  const { label, tone, action } = statuses[status]
  const confirm = useConfirm()
  // Figma's page takes the place of this one, and leads back here.
  const connect = useAction((client?: { id: string; secret: string }) => (client ? api.figma.connect(client) : api.figma.connect()), {
    onSuccess: ({ url }) => location.assign(url),
    // The message says what to do next, so it stays on the page.
    onError: () => true,
  })
  const disconnect = useAction(api.figma.disconnect, { success: 'Figma is disconnected' })
  const askDisconnect = async () => {
    const ok = await confirm({ title: 'Disconnect Figma?', body: 'The AI can’t open your Figma files until you connect again. What it has already read stays in your conversations.', confirmLabel: 'Disconnect', danger: true })
    if (ok) disconnect.mutate()
  }
  const refused = connect.error && connect.error.code !== 'invalid' ? connect.error.message : null
  const shown = status === 'connected' ? null : (refused ?? (connect.isIdle ? problem : null))
  return (
    <>
      {shown && <Notice tone="danger">{shown}</Notice>}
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
              onClick={() => (status === 'connected' ? void askDisconnect() : connect.mutate(undefined))}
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
        <p>Figma limits how often apps can read. The limit depends on your plan and seat, and is low for free and view-only seats.</p>
      </div>
      {status !== 'connected' && <OwnApp pending={connect.isPending} connect={connect.mutate} />}
    </>
  )
}

function OwnApp({ pending, connect }: { pending: boolean; connect: (client: { id: string; secret: string }) => void }) {
  const [id, setId] = useState('')
  const [secret, setSecret] = useState('')
  const { form, errors, show, clear } = useFieldErrors()
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!show({ id: id.trim() ? null : 'Enter the client ID.', secret: secret.trim() ? null : 'Enter the client secret.' })) connect({ id: id.trim(), secret: secret.trim() })
  }
  return (
    <details className={css.disclosure}>
      <summary>Use your own Figma app</summary>
      <div className={css.notes}>
        <p>Figma only lets in apps it has approved. If Connect is refused and you have an approved app, enter it here.</p>
        <p>
          Its redirect address must be <code>{`${location.origin}/api/figma/callback`}</code>
        </p>
      </div>
      <form ref={form} noValidate onSubmit={submit} className={css.form}>
        <Field label="Client ID" error={errors.id} required className={formCss.field}>
          {(control) => (
            <Input
              {...control}
              name="id"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={200}
              value={id}
              onChange={(e) => {
                setId(e.target.value)
                clear('id')
              }}
            />
          )}
        </Field>
        <Field label="Client secret" error={errors.secret} required className={formCss.field}>
          {(control) => (
            <Input
              {...control}
              name="secret"
              type="password"
              autoComplete="off"
              maxLength={500}
              value={secret}
              onChange={(e) => {
                setSecret(e.target.value)
                clear('secret')
              }}
            />
          )}
        </Field>
        <div className={css.saveRow}>
          <Button type="submit" loading={pending}>
            Connect with this app
          </Button>
        </div>
      </form>
    </details>
  )
}
