import type { ApiError, TemplateDetail, TemplateVersion } from '@pageflow/shared'
import { useState, type ReactNode } from 'react'
import { useProject, useTemplate } from '@/api/queries'
import { useTitle } from '@/lib/useTitle'
import { LinkButton } from '@/ui/Button'
import { EmptyState, ErrorState, Loaded, Skeleton } from '@/ui/Feedback'
import { DraftEditor } from './DraftEditor'
import css from './editor.module.css'
import { ProjectTemplateEditor } from './ProjectTemplateEditor'

export default function TemplateEditorPage({ templateId, projectId }: { templateId: string; projectId: string | null }) {
  return projectId ? <ForProject projectId={projectId} /> : <ForTemplate templateId={templateId} />
}

function ForTemplate({ templateId }: { templateId: string }) {
  const template = useTemplate(templateId)
  return (
    <Loaded query={template} loading={<EditorSkeleton />} error={(error) => <Failed error={error} onRetry={() => void template.refetch()} action={<LinkButton to="/templates">See all templates</LinkButton>} />}>
      {(data) => <TemplateSession template={data} />}
    </Loaded>
  )
}

/** Keeps the text being edited apart from refetched data. Another draft starts over. */
function TemplateSession({ template }: { template: TemplateDetail }) {
  const [base, setBase] = useState(template)
  const files = base.draft?.files ?? base.latest?.files
  if (!files)
    return (
      <Centered>
        <EmptyState title="This template has no code" action={<LinkButton to="/templates">See all templates</LinkButton>}>
          Create a new template instead.
        </EmptyState>
      </Centered>
    )
  return <DraftEditor key={base.draftRev} template={template} base={base} initial={files} onReplaced={setBase} />
}

function ForProject({ projectId }: { projectId: string }) {
  const project = useProject(projectId)
  // Saving pins a new version, which must not reset the editor on its way out.
  const [first, setFirst] = useState<TemplateVersion | null>(null)
  const base = first ?? project.data?.templateVersion ?? null
  if (base && !first) setFirst(base)
  return (
    <Loaded query={project} loading={<EditorSkeleton />} error={(error) => <Failed error={error} onRetry={() => void project.refetch()} action={<LinkButton to="/">Go home</LinkButton>} />}>
      {(data) =>
        base ? (
          <ProjectTemplateEditor key={base.id} project={data} base={base} onReplaced={setFirst} />
        ) : (
          <Centered>
            <EmptyState
              title="Choose a template first"
              action={
                <LinkButton variant="primary" to="/projects/$projectId/setup" params={{ projectId }}>
                  Back to setup
                </LinkButton>
              }
            >
              {data.name} doesn’t have a template to edit yet.
            </EmptyState>
          </Centered>
        )
      }
    </Loaded>
  )
}

function Centered({ children }: { children: ReactNode }) {
  useTitle('Edit template')
  return (
    <main className={css.centered}>
      <h1 className="sr-only">Edit template</h1>
      {children}
    </main>
  )
}

const Failed = ({ error, onRetry, action }: { error: ApiError; onRetry: () => void; action: ReactNode }) => (
  <Centered>{error.code === 'not_found' ? <ErrorState error={error} action={action} /> : <ErrorState error={error} onRetry={onRetry} />}</Centered>
)

const EditorSkeleton = () => (
  <div className={css.screen}>
    <div className={css.bar}>
      <Skeleton width="var(--control)" height="var(--control)" />
      <Skeleton width="9rem" />
      <Skeleton width="6rem" height="var(--control)" className={css.actions} />
    </div>
    <div className={css.panes}>
      <Skeleton height="var(--control)" />
    </div>
    <div className={css.body} data-pane="code">
      <div className={css.code}>
        <div className={css.tools}>
          <Skeleton width="9rem" height="2rem" />
        </div>
        <div className={css.lines}>
          {[38, 62, 54, 71, 46, 58, 30, 66, 50, 42].map((width, i) => (
            <Skeleton key={i} width={`${width}%`} height="0.75rem" />
          ))}
        </div>
      </div>
      <div className={css.page}>
        <div className={css.tools} />
      </div>
    </div>
  </div>
)
