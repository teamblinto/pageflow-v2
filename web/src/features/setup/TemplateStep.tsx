import type { PreviewSource, ProjectDetail, TemplateSummary, TemplateVersion } from '@pageflow/shared'
import { useEffect, useId, useMemo, useState } from 'react'
import { useTemplates } from '@/api/queries'
import { useIsMobile } from '@/lib/useMedia'
import { Button, LinkButton } from '@/ui/Button'
import { Dialog, useConfirm } from '@/ui/Dialog'
import { EmptyState, Loaded, Skeleton } from '@/ui/Feedback'
import { PageThumbnail } from '@/ui/PagePreview'
import { PageStage, SizeSwitch, type PageSize } from '../builder/PageStage'
import css from './setup.module.css'
import type { SetupDraft } from './useSetupDraft'

type Ready = TemplateSummary & { latest: TemplateVersion }

export function TemplateStep({ project, draft, error }: { project: ProjectDetail; draft: SetupDraft; error: string | null }) {
  const query = useTemplates()
  return (
    <Loaded query={query} loading={<div className={css.templates}>{[0, 1, 2].map((i) => <div key={i} className={css.template}><Skeleton className={css.templatePicture} height="auto" /><Skeleton width="40%" /><Skeleton width="80%" /></div>)}</div>}>
      {(templates) => {
        const ready = templates.filter((t): t is Ready => t.latest !== null)
        return ready.length === 0 ? (
          <EmptyState title="No templates are ready" action={<LinkButton to="/templates">Open templates</LinkButton>}>Publish a template first. This project stays saved as a draft.</EmptyState>
        ) : (
          <Picker templates={ready} project={project} draft={draft} error={error} />
        )
      }}
    </Loaded>
  )
}

function Picker({ templates, project, draft, error }: { templates: Ready[]; project: ProjectDetail; draft: SetupDraft; error: string | null }) {
  const name = useId()
  const confirm = useConfirm()
  const [previewing, setPreviewing] = useState<Ready | null>(null)
  const pinned = project.templateVersion
  const own = pinned?.projectId && draft.templateVersionId === pinned.id ? pinned : null
  const selected = own?.templateId ?? (draft.templateVersionId === pinned?.id ? pinned?.templateId : templates.find((t) => t.latest.id === draft.templateVersionId)?.id)
  // With one template there is nothing to choose.
  const only = templates.length === 1 && draft.templateVersionId === null ? templates[0]?.latest.id : undefined
  const { save } = draft
  useEffect(() => {
    if (only) void save({ templateVersionId: only })
  }, [only, save])
  const choose = async (template: Ready) => {
    if (template.id === selected) return
    if (own && !(await confirm({ title: 'Choose another template?', body: 'The template edits you made for this project won’t be used.', confirmLabel: 'Choose it' }))) return
    void draft.save({ templateVersionId: template.latest.id })
  }
  return (
    <>
      <fieldset className={css.templates} aria-describedby={error ? `${name}-error` : undefined}>
        <legend className="sr-only">Template</legend>
        {templates.map((t) => (
          <div key={t.id} className={css.template} data-selected={t.id === selected}>
            <label>
              <Thumbnail version={t.id === own?.templateId ? own : t.latest} />
              <span className={css.templateName}>
                <input type="radio" name={name} checked={t.id === selected} onChange={() => void choose(t)} aria-describedby={`${name}-${t.id}`} />
                {t.name}
              </span>
            </label>
            <p id={`${name}-${t.id}`}>{t.id === own?.templateId ? 'Edited for this project. ' : ''}{t.description}</p>
            <Button size="sm" onClick={() => setPreviewing(t)}>Preview<span className="sr-only"> {t.name}</span></Button>
          </div>
        ))}
      </fieldset>
      {error && <p id={`${name}-error`} role="alert" className={css.error}>{error}</p>}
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
  template: Ready | null
  version: TemplateVersion | null
  chosen: boolean
  onClose: () => void
  onChoose: (template: Ready) => void
}
function TemplatePreview({ template, version, chosen, onClose, onChoose }: TemplatePreviewProps) {
  const isMobile = useIsMobile()
  const [picked, setSize] = useState<PageSize | null>(null)
  const size = picked ?? (isMobile ? 'mobile' : 'desktop')
  const versionId = version?.id
  const source = useMemo((): PreviewSource | null => (versionId ? { kind: 'version', versionId } : null), [versionId])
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
      {source && <PageStage key={versionId} className={css.dialogStage} size={size} source={source} title={`${template?.name ?? 'Template'}, sample page`} />}
    </Dialog>
  )
}
