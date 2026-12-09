import type { PreviewSource } from '@pageflow/shared'
import { Monitor, Smartphone } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { cx } from '@/lib/cx'
import { Segmented } from '@/ui/Field'
import { PagePreview } from '@/ui/PagePreview'
import css from './preview.module.css'

export type PreviewSize = 'desktop' | 'mobile'
const WIDTH: Record<PreviewSize, number> = { desktop: 1280, mobile: 390 }

/** A real desktop or phone width, scaled to the space there is. */
export function SizedPreview({ source, title, size, className }: { source: PreviewSource; title: string; size: PreviewSize; className?: string }) {
  const stage = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = stage.current
    if (!el) return
    const observer = new ResizeObserver(() => el.style.setProperty('--scale', String(Math.min(1, el.clientWidth / WIDTH[size]) || 1)))
    observer.observe(el)
    return () => observer.disconnect()
  }, [size])
  return (
    <div ref={stage} className={cx(css.stage, css[size], className)}>
      <div className={css.sheet}>
        <PagePreview source={source} title={title} onLink={(href) => window.open(href, '_blank', 'noopener,noreferrer')} />
      </div>
    </div>
  )
}

export const SizeSwitch = ({ value, onChange }: { value: PreviewSize; onChange: (size: PreviewSize) => void }) => (
  <Segmented
    label="Preview size"
    value={value}
    onChange={onChange}
    options={[
      { value: 'desktop', label: 'Desktop', icon: <Monitor size={16} aria-hidden />, hideLabel: true },
      { value: 'mobile', label: 'Mobile', icon: <Smartphone size={16} aria-hidden />, hideLabel: true },
    ]}
  />
)
