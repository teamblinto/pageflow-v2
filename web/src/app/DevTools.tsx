import type { AiConnection } from '@pageflow/shared'
import { useEffect, useState } from 'react'
import { getDev, setDev, type DevSettings } from '@/api/mock/dev'
import { emit, resetStore, write } from '@/api/mock/store'
import { queryClient, useConnections, useMe } from '@/api/queries'
import { Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { Field, Segmented, Select } from '@/ui/Field'
import { signInAs } from './devSession'
import { onOpenDevTools } from './devToolsStore'

const PEOPLE = [
  ['u_maya', 'Maya (owner)'],
  ['u_theo', 'Theo (member)'],
] as const

/** Development only: reset data, change role, and reach states a healthy mock never shows. */
export default function DevTools() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault()
        setOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    const off = onOpenDevTools(() => setOpen(true))
    return () => {
      window.removeEventListener('keydown', onKey)
      off()
    }
  }, [])
  return (
    <Dialog open={open} onClose={() => setOpen(false)} title="Review tools" description="Development only. Open with Ctrl Shift E." size="sm">
      <Panel />
    </Dialog>
  )
}

function Panel() {
  const [dev, set] = useState(getDev)
  const me = useMe().data
  const claude = useConnections().data?.find((c) => c.provider === 'claude')
  const update = (patch: Partial<DevSettings>) => {
    setDev(patch)
    set(getDev())
  }
  const setClaude = (status: AiConnection['status']) =>
    void write((db) => {
      const row = db.connections.find((c) => c.provider === 'claude')
      if (row) Object.assign(row, { status, resetsAt: status === 'limited' ? new Date(Date.now() + 2 * 3_600_000).toISOString() : null })
    }).then(() => emit({ topic: 'ai', id: null }))
  return (
    <div style={{ display: 'grid', gap: 'var(--s5)' }}>
      <Field label="Signed in as">
        {(p) => (
          <Select {...p} value={me?.id ?? ''} onChange={(e) => signInAs(e.target.value)}>
            {!PEOPLE.some(([id]) => id === me?.id) && <option value={me?.id ?? ''}>{me?.name ?? 'Signed out'}</option>}
            {PEOPLE.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </Select>
        )}
      </Field>
      <div>
        <p style={{ fontWeight: 550, marginBottom: 6 }}>Network speed</p>
        <Segmented label="Network speed" value={dev.latency} onChange={(latency) => update({ latency })} options={[{ value: 'instant', label: 'Instant' }, { value: 'normal', label: 'Normal' }, { value: 'slow', label: 'Slow' }]} />
      </div>
      <div>
        <p style={{ fontWeight: 550, marginBottom: 6 }}>Failed requests</p>
        <Segmented label="Failed requests" value={dev.failures} onChange={(failures) => { update({ failures }); void queryClient.resetQueries() }} options={[{ value: 'off', label: 'None' }, { value: 'some', label: 'Some' }, { value: 'all', label: 'All' }]} />
      </div>
      <Field label="Claude connection">
        {(p) => (
          <Select {...p} value={claude?.status ?? 'connected'} onChange={(e) => setClaude(e.target.value as AiConnection['status'])}>
            <option value="connected">Connected</option>
            <option value="limited">Plan limit reached</option>
            <option value="expired">Sign-in expired</option>
            <option value="disconnected">Not connected</option>
          </Select>
        )}
      </Field>
      <Button variant="danger" onClick={() => void resetStore().then(() => { localStorage.removeItem('pf-dev'); location.assign('/') })}>Reset all mock data</Button>
    </div>
  )
}
