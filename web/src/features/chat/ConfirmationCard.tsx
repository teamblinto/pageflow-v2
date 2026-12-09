import type { ConfirmationPart } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { Check, Clock, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { plural } from '@/lib/format'
import { AssetLink } from '@/chat/ChatLog'
import { Button } from '@/ui/Button'
import css from './chatPage.module.css'
import { KIND_LABEL } from './mentions'

/** An action that waits for a yes. Once answered it shrinks to one line. */
export function ConfirmationCard({ part }: { part: ConfirmationPart }) {
  const client = useQueryClient()
  const [answered, setAnswered] = useState(false)
  const [late, setLate] = useState(() => Date.parse(part.expiresAt) <= Date.now())
  const refresh = () => void client.invalidateQueries({ queryKey: ['threads'] })
  const status = part.status === 'pending' && late ? 'expired' : part.status
  return (
    <>
      {status === 'pending' && <Request part={part} onAnswer={() => setAnswered(true)} onFailed={refresh} onExpired={() => { setLate(true); refresh() }} />}
      {/* Always present, so the outcome is announced when it arrives. */}
      <div role="status">{status !== 'pending' && <Outcome status={status} title={part.title} takeFocus={answered} />}</div>
    </>
  )
}

interface RequestProps {
  part: ConfirmationPart
  onAnswer: () => void
  onFailed: () => void
  onExpired: () => void
}
function Request({ part, onAnswer, onFailed, onExpired }: RequestProps) {
  const id = useId()
  const decide = useAction((approve: boolean) => api.threads.decide(part.id, approve), { onError: onFailed })
  // Stays busy after success until the answered request arrives.
  const answer = decide.isPending || decide.isSuccess ? decide.variables : null
  const send = (approve: boolean) => {
    onAnswer()
    decide.mutate(approve)
  }
  return (
    <section className={css.request} aria-labelledby={id}>
      <h2 id={id}>{part.title}</h2>
      <dl>
        <div>
          <dt>{KIND_LABEL[part.target.kind]}</dt>
          <dd><AssetLink asset={part.target} className="text-link" /></dd>
        </div>
        {part.details.map((d, i) => <Detail key={i} {...d} />)}
      </dl>
      <div className={css.requestFoot}>
        <Countdown until={part.expiresAt} onEnd={onExpired} />
        <Button loading={answer === false} disabled={answer === true} onClick={() => send(false)}>Decline</Button>
        <Button variant={part.kind === 'destructive' ? 'danger' : 'primary'} loading={answer === true} disabled={answer === false} onClick={() => send(true)}>{part.confirmLabel}</Button>
      </div>
    </section>
  )
}

/** Longer texts, and those with line breaks, get the full width and start folded. */
const INLINE_LENGTH = 160
const FOLDED_LENGTH = 400
const FOLDED_LINES = 6
const isShort = (text: string) => text.length <= INLINE_LENGTH && !text.includes('\n')

function Detail({ label, value, before }: ConfirmationPart['details'][number]) {
  const short = isShort(value) && isShort(before ?? '')
  const show = (name: string, text: string) => (short ? text || <em>Empty</em> : <LongText name={name} text={text} />)
  return (
    <div data-long={!short || undefined}>
      <dt>{label}</dt>
      {before === undefined ? (
        <dd>{show(label, value)}</dd>
      ) : (
        <>
          <dd><span className={css.side}>Now </span>{show(`${label}, now`, before)}</dd>
          <dd><span className={css.side}>New </span>{show(`${label}, new`, value)}</dd>
        </>
      )}
    </div>
  )
}

/** The start of a text, then all of it. The button says how much is missing, because the rest is approved too. */
function LongText({ name, text }: { name: string; text: string }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  // Never half of a character that takes two places.
  const start = text.split('\n', FOLDED_LINES).join('\n').slice(0, FOLDED_LENGTH).replace(/[\uD800-\uDBFF]$/, '')
  const hidden = text.length - start.length
  const action = open ? 'Show less' : `Show all, ${plural(hidden, 'more character')}`
  if (!text) return <em>Empty</em>
  return (
    <>
      {/* Focusable so a long text can be scrolled from the keyboard. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <pre id={id} className={css.longText} role="region" aria-label={name} tabIndex={open ? 0 : undefined}>{open ? text : start}{!open && hidden > 0 && '…'}</pre>
      {hidden > 0 && (
        <Button size="sm" aria-label={`${action} of ${name}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>{action}</Button>
      )}
    </>
  )
}

function Countdown({ until, onEnd }: { until: string; onEnd: () => void }) {
  const end = Date.parse(until)
  const [left, setLeft] = useState(() => end - Date.now())
  const finish = useRef(onEnd)
  useEffect(() => {
    finish.current = onEnd
  })
  useEffect(() => {
    const timer = setInterval(() => {
      const next = end - Date.now()
      setLeft(next)
      if (next <= 0) finish.current()
    }, 1000)
    return () => clearInterval(timer)
  }, [end])
  const seconds = Math.max(0, Math.ceil(left / 1000))
  return (
    <p className={css.countdown}>
      <span aria-hidden>Expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
      {/* A fixed time, so screen readers don't hear every second. */}
      <span className="sr-only">Expires at {new Date(end).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span>
    </p>
  )
}

const OUTCOMES = {
  approved: { icon: <Check size={14} aria-hidden />, label: 'Approved' },
  declined: { icon: <X size={14} aria-hidden />, label: 'Declined' },
  expired: { icon: <Clock size={14} aria-hidden />, label: 'Expired, nothing changed' },
}
function Outcome({ status, title, takeFocus }: { status: keyof typeof OUTCOMES; title: string; takeFocus: boolean }) {
  const line = useRef<HTMLParagraphElement>(null)
  const { icon, label } = OUTCOMES[status]
  useLayoutEffect(() => {
    // The pressed button is gone, so continue from here unless the user already moved on.
    if (takeFocus && document.activeElement === document.body) line.current?.focus({ preventScroll: true })
  }, [takeFocus])
  return (
    <p ref={line} tabIndex={-1} className={css.outcome}>
      {icon}
      <span>{label}: {title.replace(/\?$/, '')}</span>
    </p>
  )
}
