import { createLink } from '@tanstack/react-router'
import type { ComponentProps, ReactNode } from 'react'
import { cx } from '@/lib/cx'
import css from './controls.module.css'
import { Spinner } from './Feedback'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
type Size = 'sm' | 'md' | 'lg'

interface Look {
  /** One primary button per screen. */
  variant?: Variant
  size?: Size
  icon?: ReactNode
}
const look = ({ variant = 'secondary', size = 'md' }: Look, className?: string) => cx(css.button, css[variant], css[size], className)

export interface ButtonProps extends ComponentProps<'button'>, Look {
  /** Shows progress and blocks clicks without losing focus. */
  loading?: boolean
}
export function Button({ variant, size, icon, loading = false, className, children, type = 'button', onClick, ...rest }: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      className={look({ variant, size }, className)}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      onClick={(e) => {
        if (loading) e.preventDefault()
        else onClick?.(e)
      }}
    >
      {loading ? <Spinner /> : icon}
      {children}
    </button>
  )
}

export interface IconButtonProps extends Omit<ButtonProps, 'children' | 'icon'> {
  /** Accessible name, also shown as a tooltip. */
  label: string
  children: ReactNode
  shortcut?: string
}
export function IconButton({ label, shortcut, children, variant = 'ghost', className, ...rest }: IconButtonProps) {
  return (
    <Button {...rest} variant={variant} className={cx(css.iconOnly, className)} aria-label={label} data-tip={shortcut ? `${label}  ${shortcut}` : label}>
      {children}
    </Button>
  )
}

interface AnchorProps extends ComponentProps<'a'>, Look {}
/** For outside addresses. Use `LinkButton` inside the app. */
export function AnchorButton({ variant, size, icon, className, children, ...rest }: AnchorProps) {
  return (
    <a {...rest} className={look({ variant, size }, className)}>
      {icon}
      {children}
    </a>
  )
}
export const LinkButton = createLink(AnchorButton)
