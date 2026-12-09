import { Monitor, Smartphone } from 'lucide-react'
import { useLayoutEffect, useRef, type ComponentProps } from 'react'
import { cx } from '@/lib/cx'
import { Segmented } from '@/ui/Field'
import { PagePreview } from '@/ui/PagePreview'
import css from './stage.module.css'

export type PageSize = 'desktop' | 'mobile'
/** Narrower stages show the desktop layout scaled down instead of a squeezed one. */
const DESKTOP = 1200

/** The page at desktop or phone width. Changing size never reloads it. */
export function PageStage({ size, className, ...preview }: ComponentProps<typeof PagePreview> & { size: PageSize }) {
  const stage = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = stage.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (!el.clientWidth) return
      const scale = Math.min(1, el.clientWidth / DESKTOP)
      el.style.setProperty('--scale', String(scale))
      el.style.setProperty('--page-width', `${el.clientWidth / scale}px`)
      el.style.setProperty('--page-height', `${el.clientHeight / scale}px`)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return (
    <div ref={stage} className={cx(css.stage, className)} data-size={size}>
      <div className={css.page}>
        <PagePreview {...preview} />
      </div>
    </div>
  )
}

export const SizeSwitch = ({ value, onChange }: { value: PageSize; onChange: (size: PageSize) => void }) => (
  <Segmented
    label="Page size"
    value={value}
    onChange={onChange}
    options={[
      { value: 'desktop', label: 'Desktop', icon: <Monitor size={16} aria-hidden />, hideLabel: true },
      { value: 'mobile', label: 'Mobile', icon: <Smartphone size={16} aria-hidden />, hideLabel: true },
    ]}
  />
)
