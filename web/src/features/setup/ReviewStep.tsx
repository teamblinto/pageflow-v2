import { MAX, type BriefAnswer, type ProjectDetail } from '@pageflow/shared'
import { Plus, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button, IconButton, LinkButton } from '@/ui/Button'
import { Skeleton } from '@/ui/Feedback'
import { Field, Input, Textarea } from '@/ui/Field'
import { useToast } from '@/ui/Toast'
import { tooLong } from '../auth/validate'
import css from './setup.module.css'
import { Thumbnail } from './TemplateStep'
import type { SetupDraft } from './useSetupDraft'

interface ReviewStepProps {
  project: ProjectDetail
  draft: SetupDraft
  error: string | null
  onChangeTemplate: () => void
}
export function ReviewStep({ project, draft, error, onChangeTemplate }: ReviewStepProps) {
  const version = project.templateVersion
  return (
    <div className={css.columns}>
      <div className={css.main}>
        <NameField draft={draft} />
        <Field label="What should the page do?" error={tooLong(draft.prompt, MAX.prompt) ?? error}>
          {(p) => <Textarea {...p} rows={3} value={draft.prompt} onChange={(e) => draft.change({ prompt: e.target.value })} />}
        </Field>
        <Answers draft={draft} client={project.clientName} />
      </div>
      <aside className={css.chosen} aria-label="Template">
        {version && version.id === draft.templateVersionId ? <Thumbnail version={version} /> : <Skeleton className={css.templatePicture} height="auto" />}
        <div>
          <h2>{project.templateName ?? 'Template'}</h2>
          {version?.projectId && <p className="muted">Edited for this project</p>}
        </div>
        <div className={css.chosenActions}>
          <Button size="sm" onClick={onChangeTemplate}>Change template</Button>
          {version && <LinkButton to="/templates/$templateId/edit" params={{ templateId: version.templateId }} search={{ project: project.id }} size="sm">Edit template for this project</LinkButton>}
        </div>
      </aside>
    </div>
  )
}

/** Shows exactly what is typed until it is left. A project always has a name, so an empty field keeps the one from before. */
function NameField({ draft }: { draft: SetupDraft }) {
  const [typed, setTyped] = useState<string | null>(null)
  const before = useRef(draft.name)
  return (
    <Field label="Project name">
      {(p) => (
        <Input
          {...p}
          maxLength={MAX.projectName}
          value={typed ?? draft.name}
          onFocus={() => {
            before.current = draft.name
          }}
          onChange={(e) => {
            setTyped(e.target.value)
            draft.change({ name: e.target.value.trim() || before.current })
          }}
          onBlur={() => setTyped(null)}
        />
      )}
    </Field>
  )
}

const isExtra = (a: BriefAnswer) => a.id.startsWith('extra_')

function Answers({ draft, client }: { draft: SetupDraft; client: string | null }) {
  const root = useRef<HTMLElement>(null)
  const toast = useToast()
  const { answers } = draft
  const edit = (id: string, patch: Partial<BriefAnswer>) => draft.changeAnswers((now) => now.map((a) => (a.id === id ? { ...a, ...patch } : a)))
  const focus = (selector: string) => requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(selector)?.focus())
  const remove = (answer: BriefAnswer, index: number) => {
    draft.changeAnswers((now) => now.filter((a) => a.id !== answer.id))
    // Puts back one answer, so anything typed since then stays.
    const undo = () => draft.changeAnswers((now) => (now.some((a) => a.id === answer.id) ? now : now.toSpliced(index, 0, answer)))
    toast({ message: `Removed “${answer.label || 'Extra detail'}”`, action: { label: 'Undo', onClick: undo } })
    const next = answers[index + 1] ?? answers[index - 1]
    focus(next ? `[data-answer="${CSS.escape(next.id)}"] textarea` : '[data-add]')
  }
  const add = () => {
    const id = `extra_${crypto.randomUUID().slice(0, 8)}`
    draft.changeAnswers((now) => [...now, { id, label: '', value: '' }])
    focus(`[data-answer="${id}"] input`)
  }
  return (
    <section ref={root} className={css.section} aria-labelledby="answers-title">
      <div>
        <h2 id="answers-title">{client ? `Answers from ${client}` : 'Details'}</h2>
        <p className="muted">{client ? 'Edits here are for this project. The client’s response doesn’t change.' : 'Add the facts the page should use, such as the business name, services and contact details.'}</p>
      </div>
      {answers.length > 0 && (
        <ul className={css.editAnswers}>
          {answers.map((a, i) => (
            <li key={a.id} data-answer={a.id}>
              <div>
                {isExtra(a) && <Field label="Topic">{(p) => <Input {...p} maxLength={MAX.briefLabel} placeholder="Opening hours" value={a.label} onChange={(e) => edit(a.id, { label: e.target.value })} />}</Field>}
                <Field label={isExtra(a) ? 'Detail' : a.label} error={tooLong(a.value, MAX.briefAnswer)}>{(p) => <Textarea {...p} rows={1} value={a.value} onChange={(e) => edit(a.id, { value: e.target.value })} />}</Field>
              </div>
              <IconButton label={`Remove ${a.label || 'this detail'}`} size="sm" onClick={() => remove(a, i)}><X size={16} aria-hidden /></IconButton>
            </li>
          ))}
        </ul>
      )}
      <div><Button data-add icon={<Plus size={16} aria-hidden />} onClick={add}>Add a detail</Button></div>
    </section>
  )
}
