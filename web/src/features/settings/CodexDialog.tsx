import type { ApiError, CodexSignIn } from '@pageflow/shared'
import { ArrowUpRight } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { plural } from '@/lib/format'
import { AnchorButton, Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { CopyButton, Notice, Spinner } from '@/ui/Feedback'
import { useToast } from '@/ui/Toast'
import css from './settings.module.css'
import type { Guard } from './useReauth'

interface CodexDialogProps {
  initial: CodexSignIn
  guard: Guard
  onClose: () => void
}
export function CodexDialog({ initial, guard, onClose }: CodexDialogProps) {
  const toast = useToast()
  const [signIn, setSignIn] = useState(initial)
  const [problem, setProblem] = useState<string | null>(null)
  const renew = useAction(() => guard(api.ai.startCodexSignIn), {
    onSuccess: (fresh) => {
      if (!fresh) return
      setProblem(null)
      setSignIn(fresh)
    },
  })
  const cancel = useRef<HTMLButtonElement>(null)
  // The steps and the expired message replace each other. This button is always there.
  useEffect(() => cancel.current?.focus(), [problem])
  const onConnected = useEffectEvent(() => {
    toast({ message: 'Codex is connected' })
    onClose()
  })

  // Waits as long as this code is on screen. Closing the dialog cancels the sign-in.
  useEffect(() => {
    const waiting = new AbortController()
    const expiry = setTimeout(() => {
      waiting.abort()
      setProblem('This code has expired.')
    }, Date.parse(signIn.expiresAt) - Date.now())
    api.ai.waitForCodexSignIn(waiting.signal).then(
      () => {
        if (!waiting.signal.aborted) onConnected()
      },
      (error: ApiError) => {
        if (waiting.signal.aborted) return
        clearTimeout(expiry)
        setProblem(error.message)
      },
    )
    return () => {
      clearTimeout(expiry)
      waiting.abort()
    }
  }, [signIn])

  return (
    <Dialog
      open
      onClose={onClose}
      lightDismiss={false}
      title="Connect Codex"
      footer={
        <>
          <Button ref={cancel} onClick={onClose}>
            Cancel
         </Button>
          {problem && (
            <Button variant="primary" loading={renew.isPending} onClick={() => renew.mutate()}>
              Get a new code
            </Button>
          )}
        </>
      }
    >
      {problem ? (
        <Notice tone="danger">{problem} Get a new code to try again.</Notice>
      ) : (
        <>
          <ol className={css.steps}>
            <li>
              <p>Copy this code.</p>
              <div className={css.code}>
                <output aria-label="Sign-in code">{signIn.userCode}</output>
                <CopyButton value={signIn.userCode} label="Copy code" />
              </div>
            </li>
            <li>
              <p>Sign in with the ChatGPT account that pays for the plan, then enter the code.</p>
              <AnchorButton href={signIn.verificationUrl} target="_blank" rel="noreferrer" icon={<ArrowUpRight size={16} aria-hidden />}>
                Open ChatGPT sign-in<span className="sr-only"> (new tab)</span>
              </AnchorButton>
            </li>
          </ol>
          <p className={css.waiting}>
            <Spinner />
            <span>
              Waiting for you to enter the code. <TimeLeft key={signIn.expiresAt} until={signIn.expiresAt} />
            </span>
          </p>
          {import.meta.env.DEV && <p className={css.devHint}>For review, the code is approved by itself after a few seconds.</p>}
        </>
      )}
    </Dialog>
  )
}

const minutesUntil = (iso: string) => Math.max(1, Math.ceil((Date.parse(iso) - Date.now()) / 60_000))

function TimeLeft({ until }: { until: string }) {
  const [minutes, setMinutes] = useState(() => minutesUntil(until))
  useEffect(() => {
    const timer = setInterval(() => setMinutes(minutesUntil(until)), 5000)
    return () => clearInterval(timer)
  }, [until])
  return <>It expires in {plural(minutes, 'minute')}.</>
}
