import type { ProjectSummary } from '@pageflow/shared'
import { Status, type Tone } from '@/ui/Feedback'

type Subject = Pick<ProjectSummary, 'status' | 'publication'>

function describe({ status, publication }: Subject, short: boolean): { tone: Tone; label: string } {
  if (status === 'draft') return { tone: 'neutral', label: 'Draft' }
  if (status === 'building') return { tone: 'accent', label: 'Building' }
  const live = publication && (publication.state === 'public' ? 'Public' : 'Private')
  if (status === 'needs_attention') return { tone: 'warning', label: live && !short ? `${live}, needs attention` : 'Needs attention' }
  if (!publication) return { tone: 'neutral', label: 'Not published' }
  return { tone: 'success', label: publication.hasChanges ? (short ? 'Unpublished changes' : `${live}, unpublished changes`) : (live ?? '') }
}

export function ProjectStatus({ project, short = false }: { project: Subject; short?: boolean }) {
  const { tone, label } = describe(project, short)
  return (
    <Status tone={tone} pulse={project.status === 'building'}>
      {label}
    </Status>
  )
}
