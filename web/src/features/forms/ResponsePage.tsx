import type { ProjectDetail, Submission } from '@pageflow/shared'
import { Link, useNavigate } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight, Ellipsis, Trash2 } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { api } from '@/api'
import { useAction, useForm, useProjects, useSubmission, useSubmissions, useWorkspace } from '@/api/queries'
import { useUser } from '@/app/AppShell'
import { Page } from '@/app/Page'
import { formatDateTime, plural } from '@/lib/format'
import { Button, IconButton, LinkButton } from '@/ui/Button'
import { useConfirm } from '@/ui/Dialog'
import { ErrorState, Loaded, Skeleton } from '@/ui/Feedback'
import { Menu } from '@/ui/Popover'
import { AnswerView } from './AnswerView'
import css from './response.module.css'

const FORMS = { link: { to: '/forms' }, label: 'Forms' } as const

export default function ResponsePage({ submissionId }: { submissionId: string }) {
  const submission = useSubmission(submissionId)
  return (
    <Loaded
      query={submission}
      loading={
        <Page title="Response" back={FORMS} width="narrow" heading={<><h1 className="sr-only">Response</h1><Skeleton width="14rem" height="2rem" /></>}>
          <div className={css.loading}>
            {[3, 5, 3, 6, 3].map((lines, i) => (
              <div key={i}>
                <Skeleton width="8rem" height="0.875rem" />
                <Skeleton width={`${lines * 16}%`} />
              </div>
            ))}
          </div>
        </Page>
      }
      error={(error) => (
        <Page title="Response" back={FORMS} width="narrow" heading={<h1 className="sr-only">Response</h1>}>
          <ErrorState error={error} onRetry={() => void submission.refetch()} />
        </Page>
      )}
    >
      {(data) => <Response submission={data} />}
    </Loaded>
  )
}

function Response({ submission }: { submission: Submission }) {
  const { id, formId, label, schema, answers } = submission
  const user = useUser()
  // The form may be in the trash while its responses are still linked from projects.
  const formExists = useForm(formId).data !== undefined
  const create = useCreateProject(id)
  return (
    <Page
      title={label}
      heading={<Heading>{label}</Heading>}
      width="narrow"
      back={formExists ? { link: { to: '/forms/$formId/responses', params: { formId } }, label: schema.title } : FORMS}
      description={
        <>
          Sent {formatDateTime(submission.createdAt)}
          <UsedBy ids={submission.usedByProjectIds} />
        </>
      }
      actions={
        <>
          <Button variant="primary" loading={create.isPending} onClick={() => create.mutate()}>
            Create project
          </Button>
          {user.role === 'owner' && <OwnerMenu submission={submission} />}
        </>
      }
    >
      <div className={css.answers}>
        {sections(submission).map(({ id: key, heading, fields }) => (
          <section key={key} aria-label={heading ?? 'Answers'}>
            {heading && <h2>{heading}</h2>}
            <dl>
              {fields.map((field) => (
                <div key={field.id}>
                  <dt>{field.label}</dt>
                  <dd>
                    <AnswerView field={field} value={answers[field.id]} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <Neighbours formId={formId} id={id} />
    </Page>
  )
}

/** Moving between responses replaces the screen, so focus would otherwise be lost. */
function Heading({ children }: { children: string }) {
  const ref = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (document.activeElement === document.body) ref.current?.focus({ preventScroll: true })
  }, [])
  return (
    <h1 ref={ref} tabIndex={-1} className={css.heading}>
      {children}
    </h1>
  )
}

function sections({ schema }: Submission) {
  const groups: { id: string; heading: string | null; fields: Submission['schema']['fields'] }[] = []
  for (const field of schema.fields) {
    if (field.type === 'section') groups.push({ id: field.id, heading: field.label, fields: [] })
    else if (groups.length === 0) groups.push({ id: 'first', heading: null, fields: [field] })
    else groups.at(-1)?.fields.push(field)
  }
  return groups.filter((g) => g.fields.length > 0)
}

function useCreateProject(submissionId: string) {
  const navigate = useNavigate()
  const workspace = useWorkspace().data
  // Trying again after a failure continues with the same project.
  const started = useRef<ProjectDetail | null>(null)
  return useAction(
    async () => {
      started.current ??= await api.projects.create({ prompt: workspace?.defaultPrompt ?? '' })
      // The response is chosen, so setup continues with the template.
      return api.projects.updateDraft(started.current.id, { submissionId, step: 'template' })
    },
    { onSuccess: (project) => void navigate({ to: '/projects/$projectId/setup', params: { projectId: project.id } }) },
  )
}

function UsedBy({ ids }: { ids: string[] }) {
  const projects = useProjects().data?.filter((p) => ids.includes(p.id)) ?? []
  if (projects.length === 0) return null
  return (
    <span>
      {', used in '}
      {projects.map((project, i) => (
        <span key={project.id}>
          {i > 0 && ', '}
          <Link to={project.status === 'draft' ? '/projects/$projectId/setup' : '/projects/$projectId'} params={{ projectId: project.id }} className="text-link">
            {project.name}
          </Link>
        </span>
      ))}
    </span>
  )
}

function OwnerMenu({ submission: { id, formId, label, usedByProjectIds } }: { submission: Submission }) {
  const confirm = useConfirm()
  const navigate = useNavigate()
  const purge = useAction(() => api.forms.purgeSubmission(id), {
    success: 'Response deleted permanently',
    onSuccess: () => void navigate({ to: '/forms/$formId/responses', params: { formId }, replace: true }),
  })
  const ask = async () => {
    const ok = await confirm({
      title: `Permanently delete the response from “${label}”?`,
      body: `Every answer and file in it is erased for the whole team. It doesn’t go to the trash, and nobody can bring it back.${usedByProjectIds.length ? ` ${plural(usedByProjectIds.length, 'project')} made from it will keep its own copy of the answers.` : ''}`,
      confirmLabel: 'Delete permanently',
      danger: true,
    })
    if (ok) purge.mutate()
  }
  return (
    <Menu
      label="More actions"
      items={[{ label: 'Delete permanently', icon: <Trash2 size={16} aria-hidden />, danger: true, onSelect: () => void ask() }]}
      trigger={(props) => (
        <IconButton {...props} label="More actions" loading={purge.isPending}>
          <Ellipsis size={18} aria-hidden />
        </IconButton>
      )}
    />
  )
}

function Neighbours({ formId, id }: { formId: string; id: string }) {
  const all = useSubmissions(formId).data ?? []
  const index = all.findIndex((s) => s.id === id)
  if (index < 0 || all.length < 2) return null
  const newer = all[index - 1]
  const older = all[index + 1]
  return (
    <nav aria-label="Responses" className={css.neighbours}>
      {newer ? (
        <LinkButton to="/responses/$submissionId" params={{ submissionId: newer.id }} variant="ghost" icon={<ChevronLeft size={16} aria-hidden />}>
          <span className="sr-only">Previous response: </span>
          <span className="truncate">{newer.label}</span>
        </LinkButton>
      ) : (
        <span />
      )}
      <span className={css.position}>
        {index + 1} of {all.length.toLocaleString('en')}
      </span>
      {older ? (
        <LinkButton to="/responses/$submissionId" params={{ submissionId: older.id }} variant="ghost" className={css.older}>
          <span className="sr-only">Next response: </span>
          <span className="truncate">{older.label}</span>
          <ChevronRight size={16} aria-hidden />
        </LinkButton>
      ) : (
        <span />
      )}
    </nav>
  )
}
