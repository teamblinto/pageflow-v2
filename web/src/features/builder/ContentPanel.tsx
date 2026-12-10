import { isList, type PageContent, type SlotDef, type SlotManifest } from '@pageflow/shared'
import { ChevronRight } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from '@/ui/Button'
import { Notice, Spinner } from '@/ui/Feedback'
import { Switch } from '@/ui/Field'
import css from './content.module.css'
import { slotOfPath } from './edits'
import { EditingPaused, HoldText, ScalarField } from './fields'
import { ListField } from './ListField'
import { StyleFields } from './StyleFields'
import type { ContentDraft } from './useContentDraft'

/** Groups without a section of their own. */
const DETAILS = ':details'
const STYLE = ':style'
export const groupOf = (manifest: SlotManifest, slot: string) => manifest.slots.find((s) => s.key === slot)?.section ?? (manifest.variables.some((v) => v.name === slot) ? STYLE : DETAILS)

/** `at` makes jumping to the same field twice work. */
export interface FieldTarget {
  slot: string
  at: number
}

interface ContentPanelProps {
  manifest: SlotManifest
  content: PageContent
  draft: ContentDraft
  /** Why editing is paused, or null. */
  paused: string | null
  open: ReadonlySet<string>
  onOpen: (group: string, open: boolean) => void
  target: FieldTarget | null
  onReveal: (section: string | null) => void
}
/** Every editable place, grouped like the page. Works without AI. */
export function ContentPanel({ manifest, content, draft, paused, open, onOpen, target, onReveal }: ContentPanelProps) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!target) return
    const frame = requestAnimationFrame(() => {
      const el = root.current?.querySelector(`[data-slot="${CSS.escape(target.slot)}"]`)
      el?.scrollIntoView({ block: 'center' })
      const field = el?.querySelector<HTMLElement>('input:not([hidden]):enabled, textarea:enabled, [role="textbox"]') ?? el?.querySelector<HTMLElement>('button:enabled')
      field?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [target])

  const slotField = (def: SlotDef) => {
    const value = content.slots[def.key]
    const set = (next: typeof value) => next !== undefined && draft.change({ slots: { [def.key]: next } })
    const issues = draft.issues.filter((i) => slotOfPath(i.path) === def.key)
    return (
      <div key={def.key} data-slot={def.key}>
        {def.type === 'list' ? <ListField def={def} value={isList(value) ? value : []} onChange={(update) => draft.changeList(def.key, update)} issues={issues} /> : <ScalarField def={def} value={isList(value) ? undefined : value} onChange={set} error={issues[0]?.message} />}
      </div>
    )
  }
  const group = (key: string, label: string, note: string | null, children: ReactNode) => (
    <details key={key} className={css.group} open={open.has(key)} onToggle={(e) => e.currentTarget.open !== open.has(key) && onOpen(key, e.currentTarget.open)}>
      <summary>
        <ChevronRight size={16} aria-hidden />
        <h3>{label}</h3>
        {note && <span className={css.note}>{note}</span>}
      </summary>
      <fieldset
        disabled={paused !== null}
        className={css.groupBody}
        aria-label={label}
        onFocus={() => onReveal(key.startsWith(':') ? null : key)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) onReveal(null)
        }}
      >
        <EditingPaused value={paused !== null}>
          <HoldText value={draft.hold}>{children}</HoldText>
        </EditingPaused>
      </fieldset>
    </details>
  )
  const details = manifest.slots.filter((s) => !s.section)
  return (
    <div ref={root} className={css.panel}>
      <h2 className="sr-only">Content</h2>
      {paused && <Notice>{paused}</Notice>}
      {draft.status === 'collision' && (
        <Notice
          tone="warning"
          action={
            <div className={css.noticeActions}>
              <Button size="sm" onClick={draft.useTheirs}>Use the new version</Button>
              <Button size="sm" onClick={draft.keepMine}>Keep my text</Button>
            </div>
          }
        >
          Someone changed the same text while you were editing. Yours is still here but isn’t saved.
        </Notice>
      )}
      {manifest.sections.map((section) => {
        const slots = manifest.slots.filter((s) => s.section === section.key)
        const hidden = content.hiddenSections.includes(section.key)
        if (slots.length === 0 && !section.optional) return null
        return group(
          section.key,
          section.label,
          hidden ? 'Hidden' : null,
          <>
            {section.optional && <Switch label="Show on the page" checked={!hidden} disabled={paused !== null} onChange={(show) => draft.change({ hidden: { [section.key]: !show } })} />}
            {!hidden && slots.map(slotField)}
          </>,
        )
      })}
      {details.length > 0 && group(DETAILS, 'Page details', null, details.map(slotField))}
      {manifest.variables.length > 0 && group(STYLE, 'Style', null, <StyleFields variables={manifest.variables} content={content} onChange={(variables) => draft.change({ variables })} />)}
    </div>
  )
}

/** Quiet unless something needs the person. */
export function SaveState({ draft }: { draft: ContentDraft }) {
  return (
    <div className={css.saveState} role="status">
      {draft.status === 'saving' ? <><Spinner /> Saving</>
        : draft.status === 'failed' ? <><span className={css.failed}>Not saved. {draft.error}</span><Button size="sm" variant="ghost" onClick={() => void draft.flush()}>Try again</Button></>
          : draft.status === 'collision' ? 'Not saved'
            : draft.status === 'unsaved' ? (draft.invalid ? 'Fix the marked field to save it' : 'Saving') : 'All changes saved'}
    </div>
  )
}
