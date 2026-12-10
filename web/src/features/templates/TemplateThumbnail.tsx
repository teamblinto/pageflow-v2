import type { TemplateFiles, TemplateSummary } from '@pageflow/shared'
import { useMemo } from 'react'
import { useTemplate } from '@/api/queries'
import { Skeleton } from '@/ui/Feedback'
import { PageThumbnail } from '@/ui/PagePreview'

export function TemplateThumbnail({ template }: { template: TemplateSummary }) {
  return template.latest ? <PageThumbnail source={{ kind: 'version', versionId: template.latest.id }} /> : <DraftThumbnail id={template.id} />
}

function DraftThumbnail({ id }: { id: string }) {
  const { data, isPending } = useTemplate(id)
  if (data?.draft) return <Draft files={data.draft.files} />
  return isPending ? <Skeleton height="100%" radius={0} /> : null
}

function Draft({ files }: { files: TemplateFiles }) {
  return <PageThumbnail source={useMemo(() => ({ kind: 'files', files }), [files])} />
}
