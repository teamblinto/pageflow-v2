import { useId, type ReactNode, type Ref } from 'react'
import css from './settings.module.css'

interface SectionProps {
  title: string
  text?: ReactNode
  /** Lets focus move here when the control that had it disappears. */
  headingRef?: Ref<HTMLHeadingElement>
  children: ReactNode
}
export function Section({ title, text, headingRef, children }: SectionProps) {
  const id = useId()
  return (
    <section aria-labelledby={id} className={css.section}>
      <header>
        <h2 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
          {title}
        </h2>
        {text && <p>{text}</p>}
      </header>
      {children}
    </section>
  )
}
