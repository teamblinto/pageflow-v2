import type { TemplateFiles, TemplateIssue } from '@pageflow/shared'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { api } from '@/api'

export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}

/** Problems in these files. Earlier results stay on screen until new ones arrive. */
export function useTemplateCheck(files: TemplateFiles | null) {
  const settled = useDebounced(files, 350)
  const query = useQuery({
    queryKey: ['template-check', settled],
    queryFn: () => (settled ? api.templates.validate(settled) : []),
    enabled: settled !== null,
    placeholderData: keepPreviousData,
    gcTime: 0,
    staleTime: Infinity,
  })
  const issues = query.data ?? NONE
  const current = settled === files && query.isSuccess && !query.isPlaceholderData
  return {
    issues,
    errors: errorsIn(issues),
    /** False while the result doesn't describe the current files yet. */
    current,
    /** Errors in exactly these files, even right after typing. */
    findErrors: async () => errorsIn(current || !files ? issues : await api.templates.validate(files)),
    failed: query.isError,
    retry: () => void query.refetch(),
  }
}
const NONE: TemplateIssue[] = []
const errorsIn = (issues: TemplateIssue[]) => issues.filter((i) => i.severity === 'error')
export type TemplateCheck = ReturnType<typeof useTemplateCheck>
