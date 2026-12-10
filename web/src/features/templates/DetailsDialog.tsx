import type { TemplateDetail } from '@pageflow/shared'
import { useId, useState } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { useFieldErrors } from '../auth/useFieldErrors'
import { cleanDetails, detailProblems, type Details } from './details'
import { TemplateFields } from './TemplateFields'
import css from './templates.module.css'

export function DetailsDialog({ template, onClose }: { template: TemplateDetail; onClose: () => void }) {
  const formId = useId()
  const [details, setDetails] = useState<Details>({ name: template.name, description: template.description, category: template.category })
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const save = useAction((next: Details) => api.templates.updateDetails(template.id, next), {
    success: 'Details saved',
    onSuccess: onClose,
    onError: fromServer,
  })
  return (
    <Dialog
      open
      onClose={onClose}
      title="Template details"
      lightDismiss={false}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <form
        ref={form}
        id={formId}
        noValidate
        className={css.form}
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending && !show(detailProblems(details))) save.mutate(cleanDetails(details))
        }}
      >
        <TemplateFields value={details} onChange={setDetails} errors={errors} clear={clear} />
      </form>
    </Dialog>
  )
}
