import { readTemplate, type PreviewSource, type SlotManifest, type TemplateDetail } from '@pageflow/shared'
import { useNavigate } from '@tanstack/react-router'
import { Copy, Ellipsis, Pencil, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useMembers, useTemplate } from '@/api/queries'
import { Page } from '@/app/Page'
import { plural } from '@/lib/format'
import { useIsMobile } from '@/lib/useMedia'
import { Button, IconButton, LinkButton } from '@/ui/Button'
import { ErrorState, Loaded, Skeleton, Time } from '@/ui/Feedback'
import { Menu } from '@/ui/Popover'
import { useStartProject } from '../setup/useStartProject'
import css from './detail.module.css'
import { DetailsDialog } from './DetailsDialog'
import { EditableContent } from './EditableContent'
import { SizedPreview, SizeSwitch, type PreviewSize } from './SizedPreview'
import { useTemplateActions } from './useTemplateActions'
import { useTemplateVersion } from './useTemplateVersion'

const back = { link: { to: '/templates' }, label: 'Templates' } as const

export default function TemplatePage({ templateId }: { templateId: string }) {
  const template = useTemplate(templateId)
  return (
    <Loaded
      query={template}
      loading={<DetailSkeleton />}
      error={(error) => (
        <Page title="Template" back={back}>
          {error.code === 'not_found' ? (
            <ErrorState error={error} title="This template isn’t here" action={<LinkButton to="/templates">See all templates</LinkButton>} />
          ) : (
            <ErrorState error={error} onRetry={() => void template.refetch()} />
          )}
        </Page>
      )}
    >
      {(data) => <Detail template={data} />}
    </Loaded>
  )
}

const DRAFT = 'draft'

function Detail({ template }: { template: TemplateDetail }) {
  const navigate = useNavigate()
  const members = useMembers().data
  const start = useStartProject()
  const actions = useTemplateActions(() => void navigate({ to: '/templates' }))
  const [chosen, setChosen] = useState<string | null>(null)
  const [size, setSize] = useState<PreviewSize>(useIsMobile() ? 'mobile' : 'desktop')
  const [editing, setEditing] = useState(false)

  const { id, name, latest, versions, draft } = template
  const showDraft = draft !== null && (chosen === DRAFT || !latest)
  const version = showDraft ? null : (versions.find((v) => v.id === chosen) ?? latest)
  const files = version ? null : (draft?.files ?? null)
  const versionId = version?.id
  const older = useTemplateVersion(versionId && versionId !== latest?.id ? versionId : null)
  const known = versionId === latest?.id ? latest?.manifest : older.data?.manifest
  const manifest = useMemo(() => (files ? readTemplate(files['index.html']).manifest : (known ?? null)), [files, known])
  // The list from before holds the place of the next one, so the page doesn't jump.
  const [shown, setShown] = useState<SlotManifest | null>(manifest)
  if (manifest && manifest !== shown) setShown(manifest)
  const source = useMemo((): PreviewSource | null => (versionId ? { kind: 'version', versionId } : files && { kind: 'files', files }), [versionId, files])
  const author = (userId: string) => (members ? `${members.find((m) => m.id === userId)?.name ?? 'A former member'} · ` : '')
  const label = version ? `Version ${version.number}` : 'Draft'
  const rows = [
    ...(draft ? [{ key: DRAFT, title: 'Draft', notes: 'Changes that aren’t published yet.', at: draft.updatedAt, by: draft.updatedBy }] : []),
    ...versions.map((v) => ({ key: v.id, title: `Version ${v.number}`, notes: v.notes, at: v.createdAt, by: v.createdBy })),
  ]

  return (
    <Page
      title={name}
      back={back}
      description={
        <>
          {template.description && <p>{template.description}</p>}
          <p className={css.facts}>
            {template.category} · {template.projectCount ? `Used by ${plural(template.projectCount, 'project')}` : 'Not used yet'}
          </p>
        </>
      }
      actions={
        <>
          <LinkButton to="/templates/$templateId/edit" params={{ templateId: id }} variant={latest ? 'secondary' : 'primary'}>
            {latest ? 'Edit code' : 'Continue editing'}
          </LinkButton>
          {latest && (
            <Button variant="primary" loading={start.isPending} onClick={() => start.mutate({ templateVersionId: (version ?? latest).id })}>
              {version && version.id !== latest.id ? `Use version ${version.number}` : 'Use template'}
            </Button>
          )}
          <Menu
            label="Template actions"
            trigger={(props) => (
              <IconButton {...props} label="More">
                <Ellipsis size={18} aria-hidden />
              </IconButton>
            )}
            items={[
              { label: 'Edit details', icon: <Pencil size={16} aria-hidden />, onSelect: () => setEditing(true) },
              { label: 'Duplicate', icon: <Copy size={16} aria-hidden />, onSelect: () => actions.duplicate(template) },
              'separator',
              { label: 'Delete', icon: <Trash2 size={16} aria-hidden />, danger: true, onSelect: () => void actions.remove(template) },
            ]}
          />
        </>
      }
    >
      <div className={css.layout}>
        <section aria-labelledby="preview" className={css.preview}>
          <div className={css.previewBar}>
            <h2 id="preview">
              Preview <span>{label}</span>
            </h2>
            <SizeSwitch value={size} onChange={setSize} />
          </div>
          {source && <SizedPreview source={source} title={`${name}, ${label.toLowerCase()}`} size={size} className={css.frame} />}
        </section>
        <section aria-labelledby="versions" className={css.versions}>
          <h2 id="versions">Versions</h2>
          <ul>
            {rows.map((row) => (
              <li key={row.key}>
                <button type="button" className={css.version} aria-pressed={row.key === (version?.id ?? DRAFT)} onClick={() => setChosen(row.key)}>
                  <strong>
                    {row.title}
                    {row.key === latest?.id && <span className={css.latest}> Latest</span>}
                  </strong>
                  {row.notes && <span className={css.notes}>{row.notes}</span>}
                  <small>
                    {author(row.by)}
                    <Time iso={row.at} />
                  </small>
                </button>
              </li>
            ))}
          </ul>
          <p className={css.hint}>{latest ? 'Projects keep the version they were built with.' : 'Choosing this template for a project publishes its first version.'}</p>
        </section>
      </div>
      {!manifest && older.error ? <ErrorState error={older.error} onRetry={() => void older.refetch()} /> : shown && <EditableContent manifest={shown} loading={!manifest} />}
      {editing && <DetailsDialog template={template} onClose={() => setEditing(false)} />}
    </Page>
  )
}

const DetailSkeleton = () => (
  <Page title="Template" heading={<Skeleton width="12rem" height="2rem" />} back={back} description={<Skeleton width="min(28rem, 80%)" />}>
    <div className={css.layout}>
      <div className={css.preview}>
        <div className={css.previewBar}>
          <Skeleton width="8rem" />
        </div>
        <div className={css.frame} />
      </div>
      <div className={css.versions}>
        <Skeleton width="5rem" />
        <Skeleton height="4.5rem" />
        <Skeleton height="4.5rem" />
      </div>
    </div>
  </Page>
)
