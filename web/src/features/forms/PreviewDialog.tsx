import type { Answers, FormSchema } from '@pageflow/shared'
import { useState } from 'react'
import { Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { EmptyState, Notice } from '@/ui/Feedback'
import css from './editor.module.css'
import { RespondentForm } from './RespondentForm'

export const PreviewDialog = ({ schema, open, onClose }: { schema: FormSchema; open: boolean; onClose: () => void }) => (
  <Dialog open={open} onClose={onClose} title="Preview" description="Try it as a client would. Nothing is sent.">
    <Preview schema={schema} />
  </Dialog>
)

function Preview({ schema }: { schema: FormSchema }) {
  const [answers, setAnswers] = useState<Answers>({})
  const [sent, setSent] = useState(false)
  if (schema.fields.length === 0) return <EmptyState title="Nothing to preview yet">Add a question first.</EmptyState>
  if (sent)
    return (
      <div role="status" className={css.sent}>
        <p className={css.thanks}>{schema.thanksMessage}</p>
        <Notice
          action={
            <Button
              size="sm"
              // The button that had focus is gone with the form.
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
              onClick={() => {
                setAnswers({})
                setSent(false)
              }}
            >
              Start again
            </Button>
          }
        >
          Clients see this message after sending.
        </Notice>
      </div>
    )
  return (
    <RespondentForm
      schema={{ ...schema, title: schema.title || 'Untitled form' }}
      answers={answers}
      onAnswers={setAnswers}
      upload={({ name, size, type }) => Promise.resolve({ name, size, type, url: '' })}
      onSubmit={() => {
        setSent(true)
        return Promise.resolve({})
      }}
      failure={null}
      titleAs="h2"
    />
  )
}
