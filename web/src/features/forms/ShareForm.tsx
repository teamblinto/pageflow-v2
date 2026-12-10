import type { FormDetail } from '@pageflow/shared'
import { useQueryClient } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { api } from '@/api'
import { keys, storeSaved, useAction } from '@/api/queries'
import { AnchorButton } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { CopyButton } from '@/ui/Feedback'
import { Field, Input, Switch } from '@/ui/Field'
import css from './editor.module.css'
import { formUrl, shortFormUrl } from './formLink'

const OpenFormLink = ({ publicId, size }: { publicId: string; size: 'sm' | 'md' }) => (
  <AnchorButton href={formUrl(publicId)} target="_blank" rel="noreferrer" size={size} icon={<ExternalLink size={15} aria-hidden />}>
    Open form<span className="sr-only"> in a new tab</span>
  </AnchorButton>
)

/** The form’s address and whether it takes responses. Shown once it has been published. */
export function ShareBar({ form }: { form: FormDetail }) {
  const client = useQueryClient()
  const setOpen = useAction((open: boolean) => api.forms.setOpen(form.id, open), {
    success: (_, open) => (open ? 'The form is open again' : 'The form is closed'),
    onSuccess: (saved) => storeSaved(client, keys.form(form.id), saved),
  })
  const open = setOpen.isPending ? setOpen.variables : form.status === 'open'
  return (
    <section aria-label="Sharing" className={css.share}>
      <div className={css.shareLink}>
        {open ? (
          <>
            <span className={css.address}>{shortFormUrl(form.publicId)}</span>
            <CopyButton value={formUrl(form.publicId)} />
            <OpenFormLink publicId={form.publicId} size="sm" />
          </>
        ) : (
          <span>People who open the link see that the form is closed.</span>
        )}
      </div>
      <Switch label="Accept responses" className={css.accept} checked={open} onChange={(next) => !setOpen.isPending && setOpen.mutate(next)} />
    </section>
  )
}

export const PublishedDialog = ({ publicId, open, onClose }: { publicId: string; open: boolean; onClose: () => void }) => (
  <Dialog
    open={open}
    onClose={onClose}
    title="Your form is open"
    description="Send this link to your client. They don’t need an account."
    size="sm"
    footer={
      <>
        <OpenFormLink publicId={publicId} size="md" />
        <CopyButton value={formUrl(publicId)} variant="primary" size="md" />
      </>
    }
  >
    <Field label="Link">
      {(control) => (
        // Selected, so it can be copied at once.
        // eslint-disable-next-line jsx-a11y/no-autofocus
        <Input {...control} autoFocus readOnly value={formUrl(publicId)} onFocus={(e) => e.target.select()} />
      )}
    </Field>
  </Dialog>
)
