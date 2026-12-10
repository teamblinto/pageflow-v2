import { useEffect, useRef, type ReactNode } from 'react'
import { WorkspaceLogo } from '@/app/Logo'
import { useTitle } from '@/lib/useTitle'
import { Skeleton } from '@/ui/Feedback'
import css from './auth.module.css'

interface AuthLayoutProps {
  /** Null while it isn't known yet. */
  title: string | null
  text?: ReactNode
  /** Quiet lines under the form. */
  foot?: ReactNode
  /** Of the workspace someone is invited to. */
  logo?: string | null
  children?: ReactNode
}
/** Every screen before sign-in. A new title takes focus, so each step is announced. */
export function AuthLayout({ title, text, foot, logo, children }: AuthLayoutProps) {
  const heading = useRef<HTMLHeadingElement>(null)
  useTitle(title)
  useEffect(() => heading.current?.focus(), [title])
  return (
    <main className={css.screen}>
      <div className={css.column}>
        <WorkspaceLogo src={logo} size={32} />
        <header className={css.head}>
          {title ? (
            <h1 ref={heading} tabIndex={-1}>
              {title}
            </h1>
          ) : (
            <Skeleton width="70%" height="2rem" />
          )}
          {text && <p>{text}</p>}
        </header>
        {children}
        {foot && <footer className={css.foot}>{foot}</footer>}
      </div>
    </main>
  )
}

export const FieldSkeleton = () => (
  <div className={css.fieldSkeleton}>
    <Skeleton width="5rem" />
    <Skeleton height="var(--control)" radius="var(--r-md)" />
  </div>
)
