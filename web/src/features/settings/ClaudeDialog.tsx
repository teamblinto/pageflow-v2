import { ArrowUpRight } from 'lucide-react'
import { useState, type SubmitEvent } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { AnchorButton, Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { Field, Input } from '@/ui/Field'
import { useToast } from '@/ui/Toast'
import formCss from '../auth/form.module.css'
import { useFieldErrors } from '../auth/useFieldErrors'
import css from './settings.module.css'
import type { Guard } from './useReauth'

interface ClaudeDialogProps {
  url: string
  guard: Guard
  onClose: () => void
}
export function ClaudeDialog({ url, guard, onClose }: ClaudeDialogProps) {
  const toast = useToast()
  const [way, setWay] = useState<'code' | 'token'>('code')
  const [value, setValue] = useState('')
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const connect = useAction((secret: string) => guard(() => (way === 'code' ? api.ai.completeClaudeSignIn(secret) : api.ai.saveClaudeToken(secret))), {
    onSuccess: (connection) => {
      if (!connection) return
      toast({ message: 'Claude is connected' })
      onClose()
    },
    onError: fromServer,
  })
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    if (!show({ [way]: value.trim() ? null : way === 'code' ? 'Paste the code from Claude.' : 'Paste the token.' })) connect.mutate(value.trim())
  }
  const switchWay = () => {
    setWay(way === 'code' ? 'token' : 'code')
    setValue('')
    show({})
  }
  return (
    <Dialog open onClose={onClose} lightDismiss={false} title="Connect Claude">
      <form ref={form} noValidate onSubmit={submit} className={css.dialogForm}>
        <ol className={css.steps}>
          <li>
            {way === 'code' ? (
              <>
                <p>Sign in with the Claude account that pays for the plan. Claude then shows a one-time code.</p>
                <AnchorButton href={url} target="_blank" rel="noreferrer" icon={<ArrowUpRight size={16} aria-hidden />}>
                  Open Claude sign-in<span className="sr-only"> (new tab)</span>
                </AnchorButton>
              </>
            ) : (
              <p>
                On a computer with Claude Code, run <code>claude setup-token</code> in a terminal and follow the steps.
              </p>
            )}
          </li>
          <li>
            <Field key={way} label={way === 'code' ? 'Paste the one-time code' : 'Paste the token'} error={errors[way]} required className={formCss.field}>
              {(control) => (
                <Input
                  {...control}
                  name={way}
                  autoComplete={way === 'code' ? 'one-time-code' : 'off'}
                  autoCapitalize="none"
                  spellCheck={false}
                  value={value}
                  onChange={(e) => {
                    setValue(e.target.value)
                    clear(way)
                  }}
                />
              )}
            </Field>
          </li>
        </ol>
        {import.meta.env.DEV && <p className={css.devHint}>For review, this works: {way === 'code' ? 'review-code' : 'sk-ant-oat-review'}</p>}
        <div className={css.dialogActions}>
          <Button variant="ghost" className={css.otherWay} onClick={switchWay}>
            {way === 'code' ? 'Use a setup token instead' : 'Use a sign-in code instead'}
          </Button>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={connect.isPending}>
            Connect
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
