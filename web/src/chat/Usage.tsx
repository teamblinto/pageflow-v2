import type { AiConnection, LimitWindow, RunUsage, ThreadDetail } from '@pageflow/shared'
import { RefreshCw, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { useConnections, useLimits, useRefresh } from '@/api/queries'
import { cx } from '@/lib/cx'
import { formatDateTime, formatDuration, formatTokens, plural } from '@/lib/format'
import { Button, IconButton } from '@/ui/Button'
import { Skeleton, Time } from '@/ui/Feedback'
import { Popover } from '@/ui/Popover'
import { useExplain } from './aiProblem'
import css from './Usage.module.css'

type Level = 'fine' | 'low' | 'critical'
const contextLevel = (percent: number): Level => (percent >= 90 ? 'critical' : percent >= 80 ? 'low' : 'fine')
const limitLevel = (left: number): Level => (left <= 10 ? 'critical' : left <= 20 ? 'low' : 'fine')
const percentOf = (used: number, max: number) => Math.min(100, Math.round((used / max) * 100))
const leftOf = (w: LimitWindow) => Math.max(0, Math.min(100, Math.round(100 - w.usedPercent)))
/** The allowance has started again since it was read, so the number is old. */
const hasReset = (w: LimitWindow, now: number) => w.resetsAt !== null && Date.parse(w.resetsAt) <= now

/** The current time, often enough for a countdown in minutes. */
function useNow(): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** While a reply starts it has reported nothing, so the one before still counts. */
function useLatestUsage(thread: ThreadDetail | undefined): RunUsage | null {
  const usage = (thread?.activeRun ?? thread?.lastRun)?.usage ?? null
  const [known, setKnown] = useState(usage)
  if (usage && usage !== known) setKnown(usage)
  return usage ?? (thread?.activeRun ? known : null)
}

/** What this conversation and the subscription have used, as the provider reports it. */
export function Usage({ thread, provider }: { thread?: ThreadDetail | undefined; provider: string | undefined }) {
  const now = useNow()
  const connection = useConnections().data?.find((c) => c.provider === provider)
  const limits = useLimits().data?.find((l) => l.provider === provider)
  const usage = useLatestUsage(thread)
  const context = usage?.context
  const percent = context?.max ? percentOf(context.used, context.max) : null
  const left = connection?.status === 'connected' ? Math.min(100, ...(limits?.windows ?? []).filter((w) => w.planWide && !hasReset(w, now)).map(leftOf)) : 100
  const warning = left <= 10 ? `${left}% of plan left` : percent !== null && percent >= 90 ? 'Chat nearly full' : null
  return (
    <Popover
      label="Usage"
      align="start"
      trigger={(props) => (
        <Button {...props} size="sm" variant="ghost" className={cx(css.trigger, warning && css.warned)}>
          {warning ? <TriangleAlert size={14} aria-hidden /> : <Ring percent={percent} />}
          <span className="sr-only">{`Usage${percent === null ? '' : `, conversation ${percent}% full`}${warning ? ': ' : ''}`}</span>
          {warning}
        </Button>
      )}
    >
      {() => (
        <div className={css.sections}>
          <section>
            <h3>This conversation</h3>
            <Conversation thread={thread} usage={usage} />
          </section>
          {connection && <PlanLimits connection={connection} heading={<h3>{connection.name} plan</h3>} />}
          <p className={css.source}>Only numbers that the AI provider reported. Nothing is estimated.</p>
        </div>
      )}
    </Popover>
  )
}

const Ring = ({ percent }: { percent: number | null }) => (
  <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden className={css.ring} data-level={contextLevel(percent ?? 0)}>
    <circle cx={8} cy={8} r={6} />
    {percent !== null && <circle cx={8} cy={8} r={6} pathLength={100} strokeDasharray={`${percent} 100`} />}
  </svg>
)

function Conversation({ thread, usage }: { thread: ThreadDetail | undefined; usage: RunUsage | null }) {
  const total = thread?.usage
  const unreported = total?.unreported ?? 0
  if (!total || (total.reported === 0 && !usage)) return <p className={css.text}>{unreported > 0 ? 'The replies so far didn’t report any usage.' : 'Usage shows here after the next reply.'}</p>
  const context = usage?.context
  const percent = context?.max ? percentOf(context.used, context.max) : 0
  const level = contextLevel(percent)
  return (
    <>
      {context?.max ? (
        <Meter label="Context" percent={percent} level={level} value={`${formatTokens(context.used)} / ${formatTokens(context.max)}`} word={{ fine: null, low: 'Filling up', critical: 'Nearly full' }[level]} />
      ) : (
        <p className={css.line}><span>Context</span><span>{context ? `${formatTokens(context.used)}, size not reported` : 'Not reported'}</span></p>
      )}
      <table className={css.tokens}>
        <thead>
          <tr><th scope="col">Tokens</th><th scope="col">Read</th><th scope="col">From cache</th><th scope="col">Written</th></tr>
        </thead>
        <tbody>
          {usage && <TokenRow label="Latest reply" {...usage} />}
          {total.reported > 0 && <TokenRow label="All replies" {...total} />}
        </tbody>
      </table>
      {unreported > 0 && <p className={css.text}>{plural(unreported, 'reply', 'replies')} didn’t report usage and {unreported === 1 ? 'isn’t' : 'aren’t'} included.</p>}
    </>
  )
}
const TokenRow = ({ label, inputTokens, cachedTokens, outputTokens }: { label: string } & Pick<RunUsage, 'inputTokens' | 'cachedTokens' | 'outputTokens'>) => (
  <tr>
    <th scope="row">{label}</th>
    {[inputTokens, cachedTokens, outputTokens].map((n, i) => (n === null ? <td key={i} title="Not reported"><span aria-hidden>–</span><span className="sr-only">Not reported</span></td> : <td key={i} title={n.toLocaleString('en')}>{formatTokens(n)}</td>))}
  </tr>
)

/** What is left of a subscription, when that was read, and why there may be nothing. */
export function PlanLimits({ connection, heading }: { connection: AiConnection; heading: ReactNode }) {
  const { provider, name, status } = connection
  const now = useNow()
  const query = useLimits()
  const refresh = useRefresh('limits')
  const explain = useExplain()
  const limits = query.data?.find((l) => l.provider === provider)
  const signedIn = status === 'connected' || status === 'limited'
  const windows = signedIn ? (limits?.windows ?? []) : []
  const failed = limits?.problem === 'failed' || refresh.isError || query.isError
  const note = !signedIn ? explain(connection).message
    : limits?.problem === 'unsupported' ? `${name} doesn’t report plan limits for this account.`
      : failed ? (windows.length > 0 ? `Couldn’t get newer numbers from ${name}.` : `Couldn’t read the plan limits from ${name}. Try again in a few minutes.`)
        : query.data && windows.length === 0 ? `${name} hasn’t reported any plan limits.` : null
  return (
    <section className={css.limits}>
      <div className={css.head}>
        {heading}
        {signedIn && <IconButton size="sm" label={`Check ${name} limits now`} loading={refresh.isPending} onClick={() => refresh.mutate()}><RefreshCw size={14} aria-hidden /></IconButton>}
      </div>
      {signedIn && query.isPending && <Skeleton height="2.5rem" />}
      {windows.map((w) => <LimitRow key={w.id} window={w} now={now} />)}
      {note && <p role="status" className={css.text}>{note}</p>}
      {windows.length > 0 && limits?.checkedAt && <p className={css.source}>Reported by {name}, <Time iso={limits.checkedAt} /></p>}
    </section>
  )
}

function LimitRow({ window: w, now }: { window: LimitWindow; now: number }) {
  if (hasReset(w, now)) return <p className={css.line}><span>{w.label}</span><span>Has reset. Check again to see what’s left.</span></p>
  const left = leftOf(w)
  const level = limitLevel(left)
  return (
    <div>
      <Meter label={w.label} percent={left} level={level} value={`${left}% left`} word={left === 0 ? 'Used up' : { fine: null, low: 'Getting low', critical: 'Almost used up' }[level]} />
      <p className={css.text}>{w.resetsAt ? <time dateTime={w.resetsAt} title={formatDateTime(w.resetsAt)}>Resets in {formatDuration(Date.parse(w.resetsAt) - now)}</time> : 'Reset time not reported'}</p>
    </div>
  )
}

function Meter({ label, percent, level, value, word }: { label: string; percent: number; level: Level; value: string; word: string | null }) {
  const id = useId()
  return (
    <div className={css.meter} data-level={level}>
      <p className={css.line}><span id={id}>{label}</span><span>{word && <strong>{word}</strong>}{value}</span></p>
      <div role="meter" aria-labelledby={id} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={value}>
        <span style={{ width: `${percent}%` }} />
      </div>
    </div>
  )
}
