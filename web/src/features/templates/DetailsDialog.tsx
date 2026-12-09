import type { TemplateDetail } from '@pageflow/shared'
import { useId, useState } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { cleanDetails, type Details } from './details'
import { TemplateFields } from './TemplateFields'
import css from './templates.module.css'

export function DetailsDialog({ template, onClose }: { template: TemplateDetail; onClose: () => void }) {
  const formId = useId()
  const [details, setDetails] = useState<Details>({ name: template.name, description: template.description, category: template.category })
  const save = useAction((next: Details) => api.templates.updateDetails(template.id, next), {
    success: 'Details saved',
    onSuccess: onClose,
    onError: (error) => Boolean(error.fields['name']),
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
        id={formId}
        noValidate
        className={css.form}
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate(cleanDetails(details))
        }}
      >
        <TemplateFields value={details} onChange={setDetails} error={save.error} />
      </form>
    </Dialog>
  )
}
