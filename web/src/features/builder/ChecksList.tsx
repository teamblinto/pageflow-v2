import type { PageCheck } from '@pageflow/shared'
import { ChevronRight, TriangleAlert } from 'lucide-react'
import { plural } from '@/lib/format'
import { Button } from '@/ui/Button'
import css from './builder.module.css'

interface ChecksListProps {
  checks: PageCheck[]
  open: boolean
  onOpen: (open: boolean) => void
  onJump: (slot: string) => void
  /** Missing while the AI is busy or unavailable. */
  onAskAi: (() => void) | null
}
/** What the final page check found, each with a way to the field. */
export function ChecksList({ checks, open, onOpen, onJump, onAskAi }: ChecksListProps) {
  const errors = checks.filter((c) => c.severity === 'error')
  const warnings = checks.filter((c) => c.severity === 'warning')
  if (checks.length === 0) return null
  const blocked = errors.length > 0
  return (
    <details className={css.checks} data-blocked={blocked} open={open} onToggle={(e) => e.currentTarget.open !== open && onOpen(e.currentTarget.open)}>
      <summary>
        {blocked && <TriangleAlert size={15} aria-hidden />}
        <span>{blocked ? `${plural(errors.length, 'thing')} to fix before publishing` : `${plural(warnings.length, 'suggestion')} for this page`}</span>
        <ChevronRight size={15} aria-hidden className={css.chevron} />
      </summary>
      <div className={css.checksBody}>
        <ul>
          {[...errors, ...warnings].map(({ id, slot, message, severity }) => (
            <li key={id}>
              {slot ? (
                <button type="button" onClick={() => onJump(slot)}>
                  {message}
                  {blocked && severity === 'warning' && <span className="muted"> Optional</span>}
                </button>
              ) : (
                <p>{message}</p>
              )}
            </li>
          ))}
        </ul>
        {blocked && onAskAi && errors.some((c) => c.slot) && <Button size="sm" onClick={onAskAi}>Ask AI to fix</Button>}
      </div>
    </details>
  )
}
