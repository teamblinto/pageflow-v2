import type { Id, PageContent, PreviewSource, ProjectDetail } from '@pageflow/shared'
import { useMemo, useState } from 'react'
import { useSettled } from '@/lib/useSettled'

const page = (versionId: Id | undefined, content: PageContent | null) => (versionId && content ? JSON.stringify([versionId, content]) : null)

/**
 * What the stage shows: a saved version by its number, or the text being typed. Saving what is
 * already on the stage changes nothing there, so the page isn't loaded again.
 */
export function useStageSource(project: ProjectDetail, draft: PageContent | null, viewing: number | null): PreviewSource | null {
  const { id, rev, content } = project
  const versionId = project.templateVersion?.id
  const saved = useMemo(() => page(versionId, content), [versionId, content])
  const typed = useMemo(() => page(versionId, draft), [versionId, draft])
  const wanted = useMemo(
    (): { page: string | null; source: PreviewSource | null } =>
      viewing !== null
        ? { page: null, source: { kind: 'project', projectId: id, rev: viewing } }
        : { page: typed, source: typed === saved && typed ? { kind: 'project', projectId: id, rev } : versionId && draft ? { kind: 'version', versionId, content: draft } : null },
    [viewing, typed, saved, id, rev, versionId, draft],
  )
  // Typing is sent after a short pause. Everything else is shown at once.
  const settled = useSettled(wanted, 400)
  const next = wanted.source?.kind === 'version' ? settled : wanted
  const [stage, setStage] = useState(next)
  if (stage !== next && (next.page === null || next.page !== stage.page)) setStage(next)
  return stage.source
}
