import { MAX, type ProjectDetail, type SetupStep } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { Link, Navigate, useNavigate } from '@tanstack/react-router'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from '@/api'
import { keys, storeSaved, useAction, useProject } from '@/api/queries'
import { AiNotice, useAiProblem } from '@/chat/aiProblem'
import { useTitle } from '@/lib/useTitle'
import { Button, LinkButton } from '@/ui/Button'
import { ErrorState, Loaded, Skeleton } from '@/ui/Feedback'
import { tooLong } from '../auth/validate'
import { BriefStep } from './BriefStep'
import { ReviewStep } from './ReviewStep'
import css from './setup.module.css'
import { TemplateStep } from './TemplateStep'
import { useSetupDraft } from './useSetupDraft'

const STEPS: { key: SetupStep; label: string; title: string; text: string }[] = [
  { key: 'brief', label: 'Brief', title: 'Start with the brief', text: 'Pageflow writes the page from your description and a client’s answers.' },
  { key: 'template', label: 'Template', title: 'Choose a template', text: 'It sets the layout and style. The words come from the brief.' },
  { key: 'review', label: 'Review', title: 'Check it, then build', text: 'Everything here can still change. Nothing has been sent to the AI yet.' },
]

export default function SetupPage({ projectId, step }: { projectId: string; step: SetupStep | null }) {
  const query = useProject(projectId)
  useTitle(query.data ? `Set up ${query.data.name}` : 'Set up project')
  return (
    <Loaded
      query={query}
      loading={<SetupSkeleton />}
      error={(error) => (
        <main className={css.broken}>
          <ErrorState error={error} onRetry={() => void query.refetch()} {...(error.code === 'not_found' ? { title: 'This project isn’t here', action: <LinkButton to="/">Go home</LinkButton> } : {})} />
        </main>
      )}
    >
      {(project) =>
        project.status !== 'draft' ? <Navigate to="/projects/$projectId" params={{ projectId }} replace />
          : step ? <Setup project={project} step={step} />
            : <Navigate to="/projects/$projectId/setup" params={{ projectId }} search={{ step: project.step }} replace />
      }
    </Loaded>
  )
}

function Setup({ project, step }: { project: ProjectDetail; step: SetupStep }) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const draft = useSetupDraft(project)
  const block = useAiProblem('build')
  const scroller = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  /** Problems appear after trying to go on, not before. */
  const [tried, setTried] = useState(false)

  // The chosen template may be gone by the time someone comes back.
  const shown = step === 'review' && !draft.templateVersionId ? 'template' : step
  const index = STEPS.findIndex((s) => s.key === shown)
  const current = STEPS[index]
  const missing: Record<SetupStep, string | null> = {
    brief: draft.prompt.trim() ? tooLong(draft.prompt, MAX.prompt) : 'Describe the page in a sentence or two.',
    template: draft.templateVersionId ? null : 'Choose a template to continue.',
    review: null,
  }
  // The new status sends this screen to the builder.
  const build = useAction(() => api.projects.confirmBuild(project.id), { onSuccess: (next) => storeSaved(client, keys.project(project.id), next) })

  const go = (to: number) => {
    const blockedAt = STEPS.findIndex((s, i) => i < to && missing[s.key])
    const target = STEPS[blockedAt >= 0 ? blockedAt : to]
    if (!target) return
    setTried(blockedAt >= 0)
    if (target.key === shown) {
      requestAnimationFrame(() => scroller.current?.querySelector<HTMLElement>(target.key === 'brief' ? 'textarea' : 'input[type="radio"]')?.focus())
      return
    }
    void navigate({ to: '/projects/$projectId/setup', params: { projectId: project.id }, search: { step: target.key } })
  }
  // Also after Back and Forward. The first screen keeps the browser's own focus.
  const { save } = draft
  const last = useRef(shown)
  useEffect(() => {
    if (last.current === shown) return
    last.current = shown
    void save({ step: shown })
    void scroller.current?.scrollTo(0, 0)
    heading.current?.focus({ preventScroll: true })
  }, [save, shown])
  const start = async () => {
    if (missing.brief) {
      setTried(true)
      return
    }
    if (await draft.save()) build.mutate()
  }
  if (!current) return null
  const errorFor = (step: SetupStep) => (tried ? missing[step] : null)
  return (
    <div className={css.setup}>
      <header className={css.top}>
        <Link to="/" className={css.close} aria-label="Save and close" data-tip="Save and close"><X size={19} aria-hidden /></Link>
        <nav aria-label="Setup steps">
          <ol className={css.steps}>
            {STEPS.map((s, i) => (
              <li key={s.key}>
                <button type="button" aria-current={i === index ? 'step' : undefined} onClick={() => i !== index && go(i)}>
                  <span aria-hidden>{i + 1}</span>
                  {s.label}
                </button>
              </li>
            ))}
          </ol>
        </nav>
        <div className={css.saved} role="status">
          {draft.status === 'failed' ? <Button size="sm" variant="ghost" onClick={() => void draft.save()}>Not saved. Try again</Button> : <span>{draft.status === 'saving' ? 'Saving' : 'Saved'}</span>}
        </div>
      </header>
      <main ref={scroller} className={css.scroll}>
        <div className={css.content}>
          <div className={css.intro}>
            <h1 ref={heading} tabIndex={-1}>{current.title}</h1>
            <p>{current.text}</p>
          </div>
          {current.key === 'brief' && <BriefStep draft={draft} error={errorFor('brief')} />}
          {current.key === 'template' && <TemplateStep project={project} draft={draft} error={errorFor('template')} />}
          {current.key === 'review' && <ReviewStep project={project} draft={draft} error={errorFor('brief')} onChangeTemplate={() => go(1)} />}
        </div>
      </main>
      <footer className={css.foot}>
        {current.key === 'review' && block && <AiNotice problem={block} id="build-blocked">This project is saved, so you can build it later.</AiNotice>}
        <div className={css.footRow}>
          {index > 0 ? <Button onClick={() => go(index - 1)}>Back</Button> : <span />}
          {current.key === 'review' ? (
            <Button variant="primary" size="lg" disabled={block !== null} aria-describedby={block ? 'build-blocked' : undefined} loading={build.isPending} onClick={() => void start()}>Build page</Button>
          ) : (
            <Button variant="primary" size="lg" onClick={() => go(index + 1)}>Continue</Button>
          )}
        </div>
      </footer>
    </div>
  )
}

const SetupSkeleton = () => (
  <div className={css.setup}>
    <div className={css.top}><span /><Skeleton width="16rem" /><span /></div>
    <div className={css.scroll}>
      <div className={css.content}>
        <div className={css.intro}><Skeleton width="18rem" height="2.5rem" /></div>
        <div className={css.columns}><div className={css.main}><Skeleton height="6rem" /><Skeleton height="14rem" /></div><Skeleton height="20rem" radius="var(--r-lg)" /></div>
      </div>
    </div>
  </div>
)
