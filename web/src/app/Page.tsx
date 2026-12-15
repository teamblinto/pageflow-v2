import { Link, useLocation, type LinkProps } from '@tanstack/react-router'
import { ChevronLeft } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { cx } from '@/lib/cx'
import { useTitle } from '@/lib/useTitle'
import css from './shell.module.css'

interface PageProps {
  title: string
  /** Replaces the visible heading, for example with an editable one. Include an h1. */
  heading?: ReactNode
  description?: ReactNode
  /** At most one primary button. */
  actions?: ReactNode
  back?: { link: LinkProps; label: string }
  tabs?: ReactNode
  /** `narrow` for settings and forms, `wide` for grids and tables. */
  width?: 'narrow' | 'wide'
  children: ReactNode
}
/** Standard screen inside the shell: back link, title, actions, content. */
export function Page({ title, heading, description, actions, back, tabs, width = 'wide', children }: PageProps) {
  useTitle(title)
  return (
    <div className={cx(css.page, css[width])}>
      <header className={css.pageHead}>
        {back && (
          <Link {...back.link} className={css.back}>
            <ChevronLeft size={16} aria-hidden />
            {back.label}
          </Link>
        )}
        <div className={css.pageTitle}>
          <div>
            {heading ?? <h1>{title}</h1>}
            {description && <div className={css.pageText}>{description}</div>}
          </div>
          {actions && <div className={css.pageActions}>{actions}</div>}
        </div>
        {tabs}
      </header>
      {children}
    </div>
  )
}

/** Section links under a page title. */
export function TabNav({ label, items }: { label: string; items: { label: ReactNode; link: LinkProps; exact?: boolean }[] }) {
  const nav = useRef<HTMLElement>(null)
  const { pathname } = useLocation()
  // On a phone the tabs scroll, and the current one may be out of sight.
  useEffect(() => {
    // Browsers may answer with a promise. Returned from here, React would call it as a cleanup.
    void nav.current?.querySelector('[data-status="active"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [pathname])
  return (
    <nav ref={nav} aria-label={label} className={css.tabs}>
      {items.map((item, i) => (
        <Link key={i} {...item.link} activeOptions={{ exact: item.exact ?? true, includeSearch: false }}>
          {item.label}
        </Link>
      ))}
    </nav>
  )
}
