import { humanize, type AiConnection, type ModelOption } from '@pageflow/shared'
import { Check, ChevronDown, Search, Zap } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useConnections, useModels, useRefresh } from '@/api/queries'
import { useMedia } from '@/lib/useMedia'
import { Button, LinkButton } from '@/ui/Button'
import { Spinner } from '@/ui/Feedback'
import { Input, Segmented, Switch } from '@/ui/Field'
import { Popover } from '@/ui/Popover'
import { useExplain } from './aiProblem'
import css from './ModelPicker.module.css'
import { effortLabel, shortLabel } from './models'
import type { Choice } from './useModelChoice'

/** Every connected provider's models with search, and what the chosen one lets you set. */
export function ModelPicker({ choice }: { choice: Choice }) {
  const models = useModels()
  const connections = useConnections().data
  const refresh = useRefresh('models')
  const { model, options } = choice
  const effort = model && (options.effort ?? model.defaultEffort)
  return (
    <Popover
      label="Model"
      align="start"
      className={css.panel}
      trigger={(props) => (
        <Button
          {...props}
          size="sm"
          variant="ghost"
          onClick={() => {
            if (!props['aria-expanded']) refresh.mutate()
            props.onClick()
          }}
        >
          <span className="sr-only">Model: </span>
          {options.fast && <><Zap size={13} aria-hidden /><span className="sr-only">Fast mode, </span></>}
          <span>{model ? shortLabel(model.label, connections?.find((c) => c.provider === model.provider)?.name) : models.isPending ? 'Loading' : 'None available'}</span>
          {effort && <span className={css.chipEffort}>{effortLabel(effort)}</span>}
          <ChevronDown size={14} aria-hidden />
        </Button>
      )}
    >
      {(close) => <Panel choice={choice} models={models.data} checking={refresh.isPending} failed={refresh.isError} onRetry={() => refresh.mutate()} close={close} />}
    </Popover>
  )
}

interface PanelProps {
  choice: Choice
  models: ModelOption[] | undefined
  checking: boolean
  failed: boolean
  onRetry: () => void
  close: () => void
}
function Panel({ choice, models, checking, failed, onRetry, close }: PanelProps) {
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const connections = useConnections()
  const explain = useExplain()
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [activeId, setActive] = useState<string | null>(null)
  // On touch screens focus would open the keyboard over the list.
  const touch = useMedia('(pointer: coarse)')
  const { model: selected, options } = choice

  const words = query.trim().toLowerCase()
  const loading = !models || connections.isPending
  const groups = loading ? [] : byProvider(models, connections.data ?? []).flatMap(({ provider, name, connection, all }) => {
    const problem = connection && connection.status !== 'connected' ? explain(connection) : null
    const usable = problem ? [] : all.filter((m) => m.available)
    const found = usable.filter((m) => `${name} ${m.label} ${m.id} ${m.description}`.toLowerCase().includes(words))
    if (words && found.length === 0) return []
    const extra = words ? [] : found.filter((m) => m.more && m.id !== selected?.id)
    const open = expanded.has(provider)
    const note = problem?.message ?? (usable.length > 0 ? null : all.length > 0 ? 'You can’t use these models now.' : `${name} didn’t report any models.`)
    const main = found.filter((m) => !extra.includes(m))
    return [{ provider, name, note, fix: problem?.fix, extra: extra.length, open, rows: open ? [...main, ...extra] : main }]
  })
  const rows = groups.flatMap((g) => g.rows)
  const at = (modelId: string | null | undefined) => rows.findIndex((m) => m.id === modelId)
  const index = Math.max(0, at(activeId) >= 0 ? at(activeId) : at(selected?.id))
  const active = rows[index]
  const optionId = (m: ModelOption) => `${id}-${rows.indexOf(m)}`

  useEffect(() => {
    void list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active?.id])

  const pick = (m: ModelOption) => {
    choice.pick(m.id)
    // Stays open while there is more to set.
    if (m.efforts.length === 0 && !m.fastMode) close()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const go = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: -1 }[e.key]
    if (go !== undefined) {
      e.preventDefault()
      setActive((rows[go] ?? rows.at(go < 0 ? -1 : 0))?.id ?? null)
    } else if (e.key === 'Enter' && active) pick(active)
    else if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  }

  return (
    // The panel is inside the composer's form, where Enter would send the message.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div className={css.content} onKeyDown={(e) => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault() }}>
      <div className={css.search}>
        <Search size={15} aria-hidden />
        <Input
          role="combobox"
          aria-label="Search models"
          aria-autocomplete="list"
          aria-expanded={rows.length > 0}
          aria-controls={groups.filter((g) => g.rows.length > 0).map((g) => `${id}-${g.provider}`).join(' ') || undefined}
          aria-activedescendant={active && optionId(active)}
          placeholder="Search models"
          autoComplete="off"
          spellCheck={false}
          // The picker opens to find a model.
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus={!touch}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(null)
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      <div ref={list} className={css.list}>
        {loading && !failed && <p role="status" className={css.note}><Spinner /> Loading models</p>}
        {failed && !checking && (
          <div role="status" className={css.problem}>
            <p>{models ? 'Couldn’t check for new models.' : 'The models didn’t load.'}</p>
            <Button size="sm" onClick={onRetry}>Try again</Button>
          </div>
        )}
        {!loading && groups.length === 0 && <p role="status" className={css.note}>{words ? 'No models match.' : 'No AI provider is set up.'}</p>}
        {groups.map((g) => (
          <section key={g.provider} aria-labelledby={`${id}-${g.provider}-name`}>
            <h3 id={`${id}-${g.provider}-name`} className={css.provider}>{g.name}</h3>
            {g.note && (
              <div className={css.problem}>
                <p>{g.note}</p>
                {g.fix && <LinkButton to="/settings/ai" size="sm">{g.fix}</LinkButton>}
              </div>
            )}
            {g.rows.length > 0 && (
              <div id={`${id}-${g.provider}`} role="listbox" aria-labelledby={`${id}-${g.provider}-name`}>
                {g.rows.map((m) => (
                  // Keyboard use goes through the search box, as the combobox pattern expects.
                  // eslint-disable-next-line jsx-a11y/click-events-have-key-events
                  <div
                    key={m.id}
                    id={optionId(m)}
                    role="option"
                    tabIndex={-1}
                    aria-selected={m.id === selected?.id}
                    data-active={m === active}
                    className={css.option}
                    onMouseDown={(e) => e.preventDefault()}
                    onPointerMove={() => setActive(m.id)}
                    onClick={() => pick(m)}
                  >
                    <span className={css.name}>
                      {m.label}
                      {m.description && <small>{m.description}</small>}
                    </span>
                    {m.isDefault && <span className={css.badge}>Default</span>}
                    {m.id === selected?.id && <Check size={16} aria-hidden />}
                  </div>
                ))}
              </div>
            )}
            {g.extra > 0 && (
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={g.open}
                className={css.more}
                onClick={() => setExpanded((now) => new Set(g.open ? [...now].filter((p) => p !== g.provider) : [...now, g.provider]))}
              >
                {g.open ? 'Fewer models' : `More models (${g.extra})`}
              </Button>
            )}
          </section>
        ))}
      </div>
      {selected && (selected.efforts.length > 0 || selected.fastMode) && (
        <div className={css.options}>
          {selected.efforts.length > 0 && (
            <div>
              <p aria-hidden>Reasoning</p>
              <Segmented
                label="Reasoning"
                className={css.efforts}
                value={options.effort ?? selected.defaultEffort ?? ''}
                onChange={(effort) => choice.setOptions({ ...options, effort })}
                options={selected.efforts.map((value) => ({ value, label: effortLabel(value) }))}
              />
            </div>
          )}
          {selected.fastMode && <Switch label="Fast mode" hint="Quicker replies that use more of the plan" checked={options.fast} onChange={(fast) => choice.setOptions({ ...options, fast })} />}
        </div>
      )}
    </div>
  )
}

/** One group per connection, in the server's order. A provider without a connection still shows its models. */
function byProvider(models: ModelOption[], connections: AiConnection[]) {
  const providers = new Set([...connections, ...models].map((x) => x.provider))
  return [...providers].map((provider) => {
    const connection = connections.find((c) => c.provider === provider)
    return { provider, name: connection?.name ?? humanize(provider), connection, all: models.filter((m) => m.provider === provider) }
  })
}
