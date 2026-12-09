import type { TemplateFiles, TemplateSummary } from '@pageflow/shared'
import { useMemo } from 'react'
import { useTemplate } from '@/api/queries'
import { Skeleton } from '@/ui/Feedback'
import { PageThumbnail } from '@/ui/PagePreview'
import { renderSample } from './files'

export function TemplateThumbnail({ template }: { template: TemplateSummary }) {
  return template.latest ? <Rendered files={template.latest.files} /> : <DraftThumbnail id={template.id} />
}

function DraftThumbnail({ id }: { id: string }) {
  const { data, isPending } = useTemplate(id)
  if (data?.draft) return <Rendered files={data.draft.files} />
  return isPending ? <Skeleton height="100%" radius={0} /> : null
}

function Rendered({ files }: { files: TemplateFiles }) {
  return <PageThumbnail html={useMemo(() => renderSample(files), [files])} />
}
