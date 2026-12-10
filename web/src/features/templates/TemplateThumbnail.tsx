import type { TemplateFiles, TemplateSummary } from '@pageflow/shared'
import { useMemo } from 'react'
import { useTemplate } from '@/api/queries'
import { Skeleton } from '@/ui/Feedback'
import { PageThumbnail } from '@/ui/PagePreview'

export function TemplateThumbnail({ template, className }: { template: TemplateSummary; className?: string | undefined }) {
  return template.latest ? <PageThumbnail source={{ kind: 'version', versionId: template.latest.id }} className={className} /> : <DraftThumbnail id={template.id} className={className} />
}

function DraftThumbnail({ id, className }: { id: string; className: string | undefined }) {
  const { data, isPending } = useTemplate(id)
  if (data?.draft) return <Draft files={data.draft.files} className={className} />
  return isPending ? (className ? <Skeleton className={className} height="auto" /> : <Skeleton height="100%" radius={0} />) : null
}

function Draft({ files, className }: { files: TemplateFiles; className: string | undefined }) {
  return <PageThumbnail source={useMemo(() => ({ kind: 'files', files }), [files])} className={className} />
}
