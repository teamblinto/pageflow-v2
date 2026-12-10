import type { PreviewSource, ProjectDetail, TemplateSummary, TemplateVersion, TemplateVersionSummary } from '@pageflow/shared'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useId, useMemo, useState } from 'react'
import { api } from '@/api'
import { useAction, useTemplate, useTemplates } from '@/api/queries'
import { useIsMobile } from '@/lib/useMedia'
import { Button, LinkButton } from '@/ui/Button'
import { Dialog, useConfirm } from '@/ui/Dialog'
import { EmptyState, Loaded, Skeleton } from '@/ui/Feedback'
import { PageThumbnail } from '@/ui/PagePreview'
import { useToast } from '@/ui/Toast'
import { PageStage, SizeSwitch, type PageSize } from '../builder/PageStage'
import { TemplateThumbnail } from '../templates/TemplateThumbnail'
import css from './setup.module.css'
import type { SetupDraft } from './useSetupDraft'

export function TemplateStep({ project, draft, error }: { project: ProjectDetail; draft: SetupDraft; error: string | null }) {
  const query = useTemplates()
  return (
    <Loaded query={query} loading={<div className={css.templates}>{[0, 1, 2].map((i) => <div key={i} className={css.template}><Skeleton className={css.templatePicture} height="auto" /><Skeleton width="40%" /><Skeleton width="80%" /></div>)}</div>}>
      {(templates) =>
        templates.length === 0 ? (
          <EmptyState title="No templates yet" action={<LinkButton to="/templates">Open templates</LinkButton>}>Create a template first. This project stays saved as a draft.</EmptyState>
        ) : (
          <Picker templates={templates} project={project} draft={draft} error={error} />
        )
      }
    </Loaded>
  )
}

function Picker({ templates, project, draft, error }: { templates: TemplateSummary[]; project: ProjectDetail; draft: SetupDraft; error: string | null }) {
  const name = useId()
  const confirm = useConfirm()
  const navigate = useNavigate()
  const toast = useToast()
  const [previewing, setPreviewing] = useState<TemplateSummary | null>(null)
  const pinned = project.templateVersion
  const own = pinned?.projectId && draft.templateVersionId === pinned.id ? pinned : null
  const saved = own?.templateId ?? (draft.templateVersionId === pinned?.id ? pinned?.templateId : templates.find((t) => t.latest && t.latest.id === draft.templateVersionId)?.id)
  // A project is built from a fixed version. A new template has only a draft, which becomes version 1 here.
  const publish = useAction(
    async ({ id }: TemplateSummary) => {
      const { latest } = await api.templates.publishVersion(id, 'First version.')
      if (latest) await draft.save({ templateVersionId: latest.id })
    },
    {
      onError: (problem, { id, name }) => {
        toast({ message: `“${name}” can’t be used yet. ${problem.message}`, tone: 'error', action: { label: 'Edit', onClick: () => void navigate({ to: '/templates/$templateId/edit', params: { templateId: id } }) } })
        return true
      },
    },
  )
  const selected = publish.isPending ? publish.variables.id : saved
  // With one template there is nothing to choose, unless choosing it would publish it.
  const only = templates.length === 1 && draft.templateVersionId === null ? templates[0]?.latest?.id : undefined
  const { save } = draft
  useEffect(() => {
    if (only) void save({ templateVersionId: only })
  }, [only, save])
  const choose = async (template: TemplateSummary) => {
    if (template.id === selected || publish.isPending) return
    if (own && !(await confirm({ title: 'Choose another template?', body: 'The template edits you made for this project won’t be used.', confirmLabel: 'Choose it' }))) return
    if (template.latest) void draft.save({ templateVersionId: template.latest.id })
    else publish.mutate(template)
  }
  return (
    <>
      <fieldset className={css.templates} aria-busy={publish.isPending} aria-describedby={error ? `${name}-error` : undefined}>
        <legend className="sr-only">Template</legend>
        {templates.map((t) => (
          <div key={t.id} className={css.template} data-selected={t.id === selected}>
            <label>
              {t.id === own?.templateId ? <Thumbnail version={own} /> : <TemplateThumbnail template={t} className={css.templatePicture} />}
              <span className={css.templateName}>
                <input type="radio" name={name} checked={t.id === selected} onChange={() => void choose(t)} aria-describedby={`${name}-${t.id}`} />
                {t.name}
              </span>
            </label>
            <p id={`${name}-${t.id}`}>{t.id === own?.templateId ? 'Edited for this project. ' : t.latest ? '' : 'Draft. Choosing it publishes version 1. '}{t.description}</p>
            <Button size="sm" onClick={() => setPreviewing(t)}>Preview<span className="sr-only"> {t.name}</span></Button>
          </div>
        ))}
      </fieldset>
      {error && !publish.isPending && <p id={`${name}-error`} role="alert" className={css.error}>{error}</p>}
      <TemplatePreview
        template={previewing}
        version={previewing && (previewing.id === own?.templateId ? own : previewing.latest)}
        chosen={previewing?.id === selected}
        onClose={() => setPreviewing(null)}
        onChoose={(t) => {
          setPreviewing(null)
          void choose(t)
        }}
      />
    </>
  )
}

export function Thumbnail({ version }: { version: TemplateVersion }) {
  return <PageThumbnail source={{ kind: 'version', versionId: version.id }} className={css.templatePicture} />
}

interface TemplatePreviewProps {
  template: TemplateSummary | null
  version: TemplateVersionSummary | null
  chosen: boolean
  onClose: () => void
  onChoose: (template: TemplateSummary) => void
}
function TemplatePreview({ template, version, chosen, onClose, onChoose }: TemplatePreviewProps) {
  const isMobile = useIsMobile()
  const [picked, setSize] = useState<PageSize | null>(null)
  const size = picked ?? (isMobile ? 'mobile' : 'desktop')
  const versionId = version?.id
  const source = useMemo((): PreviewSource | null => (versionId ? { kind: 'version', versionId } : null), [versionId])
  const stage = { className: css.dialogStage ?? '', size, title: `${template?.name ?? 'Template'}, sample page` }
  return (
    <Dialog
      open={template !== null}
      onClose={onClose}
      title={template?.name ?? ''}
      size="lg"
      className={css.dialog}
      footer={
        template && (
          <>
            <div className={css.dialogSize}><SizeSwitch value={size} onChange={setSize} /></div>
            <Button variant="primary" onClick={() => (chosen ? onClose() : onChoose(template))}>{chosen ? 'Keep this template' : 'Use this template'}</Button>
          </>
        )
      }
    >
      {source ? <PageStage key={versionId} {...stage} source={source} /> : template && <DraftStage key={template.id} id={template.id} {...stage} />}
    </Dialog>
  )
}

function DraftStage({ id, ...stage }: { id: string; className: string; size: PageSize; title: string }) {
  const query = useTemplate(id)
  const files = query.data?.draft?.files
  const source = useMemo((): PreviewSource | null => (files ? { kind: 'files', files } : null), [files])
  return (
    <Loaded query={query} loading={<Skeleton className={stage.className} height="auto" />}>
      {() => source && <PageStage {...stage} source={source} />}
    </Loaded>
  )
}
