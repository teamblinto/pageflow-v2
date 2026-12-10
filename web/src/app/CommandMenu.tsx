import { MAX, type AssetKind, type SearchResult } from '@pageflow/shared'
import { useNavigate } from '@tanstack/react-router'
import { ClipboardList, FileText, FolderOpen, Home, LayoutTemplate, MessageSquare, Moon, Plus, Search, Settings, Sun, UserPlus } from 'lucide-react'
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { api } from '@/api'
import { useAction, useMe, useSearch, useWorkspace } from '@/api/queries'
import { setTheme } from '@/lib/theme'
import { Dialog } from '@/ui/Dialog'
import { Kbd, Spinner } from '@/ui/Feedback'
import css from './command.module.css'

const Context = createContext<{ open: () => void }>({ open: () => undefined })
export const useCommandMenu = () => useContext(Context)

const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

/** Ctrl or ⌘ K anywhere. G then a letter jumps straight to a screen. */
export function CommandMenuProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const signedIn = Boolean(useMe().data)
  const navigate = useNavigate()
  const pendingG = useRef(0)
  useEffect(() => {
    if (!signedIn) return
    const go: Record<string, () => void> = {
      h: () => void navigate({ to: '/' }),
      c: () => void navigate({ to: '/chat' }),
      f: () => void navigate({ to: '/forms' }),
      t: () => void navigate({ to: '/templates' }),
      s: () => void navigate({ to: '/settings/profile' }),
    }
    const onKey = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase()
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && key === 'k') {
        e.preventDefault()
        // Never on top of another dialog.
        setOpen((was) => !was && !document.querySelector('dialog[open]'))
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || document.querySelector('dialog[open], [popover="auto"]:popover-open')) return
      if (performance.now() - pendingG.current < 1000 && go[key]) {
        e.preventDefault()
        go[key]()
        pendingG.current = 0
      } else pendingG.current = key === 'g' ? performance.now() : 0
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate, signedIn])
  const value = useMemo(() => ({ open: () => setOpen(true) }), [])
  return (
    <Context value={value}>
      {children}
      <Dialog open={open && signedIn} onClose={() => setOpen(false)} title="Search and commands" hideTitle className={css.dialog}>
        <CommandList close={() => setOpen(false)} />
      </Dialog>
    </Context>
  )
}

interface Entry {
  id: string
  group: string
  label: string
  hint?: string
  keys?: string
  icon: ReactNode
  run: () => void
}
const GROUPS: Record<AssetKind, string> = { project: 'Projects', form: 'Forms', template: 'Templates', submission: 'Responses' }
const icons: Record<AssetKind, ReactNode> = {
  project: <FolderOpen size={17} aria-hidden />,
  form: <FileText size={17} aria-hidden />,
  template: <LayoutTemplate size={17} aria-hidden />,
  submission: <ClipboardList size={17} aria-hidden />,
}

function CommandList({ close }: { close: () => void }) {
  const id = useId()
  const navigate = useNavigate()
  const isOwner = useMe().data?.role === 'owner'
  const defaultPrompt = useWorkspace().data?.defaultPrompt ?? ''
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const results = useSearch(text.trim())
  const newProject = useAction(() => api.projects.create({ prompt: defaultPrompt }), { onSuccess: (p) => { close(); void navigate({ to: '/projects/$projectId/setup', params: { projectId: p.id } }) } })
  const newForm = useAction(() => api.forms.create(), { onSuccess: (f) => { close(); void navigate({ to: '/forms/$formId', params: { formId: f.id } }) } })
  const busy = newProject.isPending || newForm.isPending

  const openResult = (r: SearchResult) => {
    if (r.kind === 'project') void navigate({ to: '/projects/$projectId', params: { projectId: r.id } })
    else if (r.kind === 'form') void navigate({ to: '/forms/$formId', params: { formId: r.id } })
    else if (r.kind === 'template') void navigate({ to: '/templates/$templateId', params: { templateId: r.id } })
    else void navigate({ to: '/responses/$submissionId', params: { submissionId: r.id } })
  }
  const then = (fn: () => void) => () => { close(); fn() }
  const size = 17
  const commands: Entry[] = [
    { id: 'new-project', group: 'Create', label: 'New project', icon: <Plus size={size} aria-hidden />, run: () => newProject.mutate() },
    { id: 'new-form', group: 'Create', label: 'New form', icon: <Plus size={size} aria-hidden />, run: () => newForm.mutate() },
    { id: 'new-chat', group: 'Create', label: 'New chat', icon: <Plus size={size} aria-hidden />, run: then(() => void navigate({ to: '/chat' })) },
    ...(isOwner ? [{ id: 'invite', group: 'Create', label: 'Invite a member', icon: <UserPlus size={size} aria-hidden />, run: then(() => void navigate({ to: '/settings/members' })) }] : []),
    { id: 'home', group: 'Go to', label: 'Home', keys: 'G H', icon: <Home size={size} aria-hidden />, run: then(() => void navigate({ to: '/' })) },
    { id: 'chat', group: 'Go to', label: 'Chat', keys: 'G C', icon: <MessageSquare size={size} aria-hidden />, run: then(() => void navigate({ to: '/chat' })) },
    { id: 'forms', group: 'Go to', label: 'Forms', keys: 'G F', icon: <FileText size={size} aria-hidden />, run: then(() => void navigate({ to: '/forms' })) },
    { id: 'templates', group: 'Go to', label: 'Templates', keys: 'G T', icon: <LayoutTemplate size={size} aria-hidden />, run: then(() => void navigate({ to: '/templates' })) },
    { id: 'settings', group: 'Go to', label: 'Settings', keys: 'G S', icon: <Settings size={size} aria-hidden />, run: then(() => void navigate({ to: '/settings/profile' })) },
    { id: 'light', group: 'Appearance', label: 'Use light theme', icon: <Sun size={size} aria-hidden />, run: then(() => setTheme('light')) },
    { id: 'dark', group: 'Appearance', label: 'Use dark theme', icon: <Moon size={size} aria-hidden />, run: then(() => setTheme('dark')) },
  ]
  const q = text.trim().toLowerCase()
  const found: Entry[] = (results.data ?? []).map((r) => ({ id: `${r.kind}-${r.id}`, group: GROUPS[r.kind], label: r.label, hint: r.hint, icon: icons[r.kind], run: then(() => openResult(r)) }))
  const entries = q ? [...found, ...commands.filter((c) => c.label.toLowerCase().includes(q))] : [...commands.slice(0, isOwner ? 4 : 3), ...found.filter((f) => f.group === 'Projects').slice(0, 4), ...commands.slice(isOwner ? 4 : 3)]
  const current = Math.min(active, entries.length - 1)

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [current, text])

  return (
    <>
      <div className={css.search}>
        {busy || (results.isFetching && q) ? <Spinner /> : <Search size={18} aria-hidden />}
        <input
          type="text"
          role="combobox"
          aria-expanded
          aria-controls={`${id}-list`}
          aria-activedescendant={entries[current] ? `${id}-${current}` : undefined}
          aria-label="Search or run a command"
          placeholder="Search or run a command"
          autoComplete="off"
          maxLength={MAX.search}
          spellCheck={false}
          // Opening the menu is a request to type.
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          value={text}
          onChange={(e) => { setText(e.target.value); setActive(0) }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              const step = e.key === 'ArrowDown' ? 1 : -1
              if (entries.length) setActive((current + step + entries.length) % entries.length)
            } else if (e.key === 'Enter') {
              e.preventDefault()
              if (!busy) entries[current]?.run()
            }
          }}
        />
        <Kbd>Esc</Kbd>
      </div>
      <div ref={list} id={`${id}-list`} role="listbox" aria-label="Results" className={css.list}>
        {entries.length === 0 && !results.isFetching && <p className={css.none}>No results for “{text.trim()}”</p>}
        {entries.map((entry, i) => (
          <div key={entry.id} role="presentation">
            {entry.group !== entries[i - 1]?.group && <p role="presentation" className={css.group}>{entry.group}</p>}
            {/* Keyboard use goes through the input, as the combobox pattern expects. */}
            {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events */}
            <div id={`${id}-${i}`} role="option" tabIndex={-1} aria-selected={i === current} className={css.option} onPointerMove={() => setActive(i)} onClick={entry.run}>
              {entry.icon}
              <span className="truncate">{entry.label}</span>
              {entry.hint && <span className={css.hint}>{entry.hint}</span>}
              {entry.keys && <span className={css.keys}>{entry.keys.split(' ').map((k) => <Kbd key={k}>{k}</Kbd>)}</span>}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
