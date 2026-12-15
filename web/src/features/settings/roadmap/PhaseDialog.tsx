import { MAX, type RoadmapPhase } from '@pageflow/shared'
import { useId, useState } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { Field, Input } from '@/ui/Field'
import { useFieldErrors } from '../../auth/useFieldErrors'
import { showRoadmap } from './useRoadmapActions'

/** Adds a phase, or renames the one given. */
export function PhaseDialog({ phase, onClose }: { phase: RoadmapPhase | null; onClose: () => void }) {
  const formId = useId()
  const [title, setTitle] = useState(phase?.title ?? '')
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const save = useAction((next: string) => (phase ? api.roadmap.renamePhase(phase.id, next) : api.roadmap.addPhase(next)), {
    onSuccess: (next) => {
      showRoadmap(next)
      onClose()
    },
    onError: fromServer,
  })
  return (
    <Dialog
      open
      size="sm"
      onClose={onClose}
      title={phase ? 'Rename phase' : 'Add phase'}
      lightDismiss={false}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>
            {phase ? 'Save' : 'Add phase'}
          </Button>
        </>
      }
    >
      <form
        ref={form}
        id={formId}
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending && !show({ title: title.trim() ? null : 'Enter a title.' })) save.mutate(title.trim())
        }}
      >
        <Field label="Title" error={errors['title']} required>
          {(control) => (
            <Input
              {...control}
              // The dialog is this one field.
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
              autoComplete="off"
              placeholder="Phase 4: …"
              maxLength={MAX.roadmapTitle}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                clear('title')
              }}
            />
          )}
        </Field>
      </form>
    </Dialog>
  )
}
