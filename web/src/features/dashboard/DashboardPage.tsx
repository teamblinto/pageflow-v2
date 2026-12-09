import type { ProjectSummary } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { useState } from 'react'
import { api } from '@/api'
import { keys, useAction, useProjects } from '@/api/queries'
import { Composer } from '@/chat/Composer'
import { useMedia } from '@/lib/useMedia'
import { useTitle } from '@/lib/useTitle'
import { Button } from '@/ui/Button'
import { EmptyState, Loaded, Skeleton } from '@/ui/Feedback'
import { SearchInput, Segmented } from '@/ui/Field'
import css from './dashboard.module.css'
import { ProjectCard } from './ProjectCard'

export default function DashboardPage() {
  const projects = useProjects()
  useTitle('Home')
  return (
    <div className={css.page}>
      <Start />
      <Loaded query={projects} loading={<GridSkeleton />}>
        {(list) => (list.length === 0 ? <FirstRun /> : <Projects projects={list} />)}
      </Loaded>
    </div>
  )
}

function Start() {
  const client = useQueryClient()
  const navigate = useNavigate()
  // On touch screens focus would open the keyboard over the projects.
  const hasKeyboard = useMedia('(pointer: fine)')
  const [prompt, setPrompt] = useState('')
  const create = useAction((text: string) => api.projects.create({ prompt: text }), {
    onSuccess: (project) => {
      client.setQueryData(keys.project(project.id), project)
      void navigate({ to: '/projects/$projectId/setup', params: { projectId: project.id } })
    },
  })
  const start = (text: string) => {
    if (!create.isPending) create.mutate(text)
  }
  return (
    <section className={css.start}>
      <h1>What are we building?</h1>
      <Composer
        large
        // Starting a project is what this screen is for.
        // eslint-disable-next-line jsx-a11y/no-autofocus
        autoFocus={hasKeyboard}
        rows={2}
        label="Describe the page"
        placeholder="A landing page for a solar installer. Lead with the fixed price."
        sendLabel="Start project"
        value={prompt}
        onChange={setPrompt}
        onSubmit={() => start(prompt)}
        sending={create.isPending}
      >
        {prompt.trim() === '' && (
          <Button size="sm" variant="ghost" onClick={() => start('')}>
            Start from a client’s answers <ArrowRight size={14} aria-hidden />
          </Button>
        )}
      </Composer>
    </section>
  )
}

const FILTERS = {
  all: { label: 'All', test: () => true },
  drafts: { label: 'Drafts', test: (p: ProjectSummary) => p.status === 'draft' },
  published: { label: 'Published', test: (p: ProjectSummary) => p.publication !== null },
}
type Filter = keyof typeof FILTERS
/** Below this everything is visible at a glance. */
const ENOUGH = 6

function Projects({ projects }: { projects: ProjectSummary[] }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const many = projects.length >= ENOUGH
  const words = search.trim().toLowerCase()
  const shown = many ? projects.filter((p) => FILTERS[filter].test(p) && (!words || `${p.name} ${p.clientName ?? ''}`.toLowerCase().includes(words))) : projects
  return (
    <section aria-labelledby="projects-title">
      <div className={css.bar}>
        <h2 id="projects-title">Projects</h2>
        {many && (
          <div className={css.tools}>
            <Segmented label="Show" value={filter} onChange={setFilter} options={(Object.keys(FILTERS) as Filter[]).map((value) => ({ value, label: FILTERS[value].label }))} />
            <SearchInput label="Search projects" placeholder="Search" className={css.search} value={search} onChange={setSearch} />
          </div>
        )}
      </div>
      <p className="sr-only" role="status">{many && (words || filter !== 'all') ? `${shown.length} of ${projects.length} projects` : ''}</p>
      {shown.length === 0 ? (
        <EmptyState
          title="No projects match"
          action={
            <Button
              onClick={() => {
                setFilter('all')
                setSearch('')
              }}
            >
              Show all projects
            </Button>
          }
        />
      ) : (
        <ul className={css.grid}>
          {shown.map((project) => <ProjectCard key={project.id} project={project} />)}
        </ul>
      )}
    </section>
  )
}

const FirstRun = () => (
  <EmptyState title="Your first page starts above">
    Describe it, pick a client’s answers and a template, and Pageflow writes the page. Every project you start is kept here.
  </EmptyState>
)

const GridSkeleton = () => (
  <>
    <div className={css.bar}><Skeleton width="5rem" /></div>
    <div className={css.grid}>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className={css.card}>
          <Skeleton height="auto" radius="var(--r-lg)" className={css.picture} />
          <Skeleton width="55%" />
          <Skeleton width="35%" height="0.75rem" />
        </div>
      ))}
    </div>
  </>
)
