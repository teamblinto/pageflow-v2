import { MAX, type Visibility } from '@pageflow/shared'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/api'
import { useWorkspace } from '@/api/queries'
import { Field, Input } from '@/ui/Field'
import { useSettled } from '@/lib/useSettled'
import css from './publishing.module.css'

/** Checks an address while it is typed. `ok` is null until the answer is in. */
export function useSlugCheck(projectId: string, slug: string, current?: string) {
  const settled = useSettled(slug, 300)
  const changed = slug !== current
  const query = useQuery({ queryKey: ['publishing', projectId, 'slug', settled], queryFn: () => api.publishing.checkSlug(projectId, settled), enabled: settled !== current })
  const answer = settled === slug ? query.data : undefined
  return { ok: changed ? (answer?.ok ?? null) : true, reason: (changed && answer?.reason) || null }
}

interface SlugFieldProps {
  slug: string
  onChange: (slug: string) => void
  visibility: Visibility
  error: string | null
  hint?: string
  startFocused?: boolean
}
export function SlugField({ slug, onChange, visibility, error, hint, startFocused }: SlugFieldProps) {
  const hosts = useWorkspace().data?.pageHosts
  return (
    <Field label="Address" error={error} hint={hint}>
      {(p) => (
        <div className={css.address}>
          <span>{hosts?.[visibility]}/</span>
          {/* Focus follows the button that opened this field. */}
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          <Input {...p} autoFocus={startFocused} autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={MAX.slug} value={slug} onChange={(e) => onChange(e.target.value.toLowerCase().replace(/\s+/g, '-'))} />
        </div>
      )}
    </Field>
  )
}
