import { MAX } from '@pageflow/shared'
import { useState } from 'react'
import { isSubmitKey } from '@/lib/keys'
import { cx } from '@/lib/cx'
import css from './builder.module.css'

/** A title that is also its own rename field. Saves on Enter or when left; Escape puts the old name back. */
export function ProjectName({ name, onRename, className }: { name: string; onRename: (name: string) => void; className?: string }) {
  const [typed, setTyped] = useState<string | null>(null)
  return (
    <input
      className={cx(css.name, className)}
      aria-label="Project name"
      autoComplete="off"
      spellCheck={false}
      maxLength={MAX.projectName}
      title={name}
      value={typed ?? name}
      onChange={(e) => setTyped(e.target.value)}
      onKeyDown={(e) => {
        if (isSubmitKey(e)) e.currentTarget.blur()
        if (e.key === 'Escape') setTyped(null)
      }}
      onBlur={() => {
        const next = typed?.trim()
        setTyped(null)
        if (next && next !== name) onRename(next)
      }}
    />
  )
}
