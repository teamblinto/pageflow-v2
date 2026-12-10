import { ArrowUpRight } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { AnchorButton, Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { Notice } from '@/ui/Feedback'
import { Field, Input } from '@/ui/Field'
import { useToast } from '@/ui/Toast'
import formCss from '../auth/form.module.css'
import { useFieldErrors } from '../auth/useFieldErrors'
import css from './settings.module.css'

interface FigmaDialogProps {
  /** Figma's sign-in page. */
  initial: string
  /** Changes by itself when the browser is on the server's own computer. */
  connected: boolean
  onClose: () => void
}
export function FigmaDialog({ initial, connected, onClose }: FigmaDialogProps) {
  const toast = useToast()
  const [url, setUrl] = useState(initial)
  const [address, setAddress] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const onConnected = useEffectEvent(() => {
    toast({ message: 'Figma is connected' })
    onClose()
  })
  useEffect(() => {
    if (connected) onConnected()
  }, [connected])

  // It takes the place of the form, so focus has to move.
  const again = useRef<HTMLButtonElement>(null)
  useEffect(() => again.current?.focus(), [problem])

  const renew = useAction(api.figma.connect, {
    onSuccess: (fresh) => {
      setUrl(fresh.url)
      setAddress('')
      setProblem(null)
    },
  })
  const complete = useAction(api.figma.complete, {
    onError: (error) => {
      if (error.code === 'invalid') return fromServer(error)
      // This sign-in is over. The message says why.
      setProblem(error.message)
      return true
    },
  })
  const cancel = () => {
    // The server ends it after a few minutes anyway.
    api.figma.cancel().catch(() => undefined)
    onClose()
  }
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!show({ address: address.trim() ? null : 'Paste the address of the last page.' })) complete.mutate(address.trim())
  }
  return (
    <Dialog open onClose={cancel} lightDismiss={false} title="Connect Figma">
      {problem ? (
        <>
          <Notice tone="danger">{problem}</Notice>
          <div className={css.dialogActions}>
            <Button onClick={cancel}>Cancel</Button>
            <Button ref={again} variant="primary" loading={renew.isPending} onClick={() => renew.mutate()}>
              Start again
            </Button>
          </div>
        </>
      ) : (
        <form ref={form} noValidate onSubmit={submit} className={css.dialogForm}>
          <ol className={css.steps}>
            <li>
              <p>Allow access in Figma within 5 minutes. Figma calls the app Claude Code, because that is what Pageflow uses to read your files.</p>
              <AnchorButton href={url} target="_blank" rel="noreferrer" icon={<ArrowUpRight size={16} aria-hidden />}>
                Open Figma sign-in<span className="sr-only"> (new tab)</span>
              </AnchorButton>
            </li>
            <li>
              <p>The last page probably can’t be opened. That’s expected. Copy its whole address from the browser’s address bar and paste it here. If it says that you’re signed in, this window closes by itself.</p>
              <Field label="Address of the last page" error={errors.address} required className={formCss.field}>
                {(control) => (
                  <Input
                    {...control}
                    name="address"
                    placeholder="http://localhost:…"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={address}
                    onChange={(e) => {
                      setAddress(e.target.value)
                      clear('address')
                    }}
                  />
                )}
              </Field>
            </li>
          </ol>
          <div className={css.dialogActions}>
            <Button onClick={cancel}>Cancel</Button>
            <Button type="submit" variant="primary" loading={complete.isPending}>
              Connect
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  )
}
