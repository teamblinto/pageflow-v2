import type { TemplateFiles } from '@pageflow/shared'
import { useNavigate } from '@tanstack/react-router'
import { FileUp } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { api } from '@/api'
import { useAction } from '@/api/queries'
import { plural } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { Radio } from '@/ui/Field'
import { useFieldErrors } from '../auth/useFieldErrors'
import { cleanDetails, detailProblems, type Details } from './details'
import { pickFiles, readFiles } from './importFiles'
import { IssueList } from './IssueList'
import { TemplateFields } from './TemplateFields'
import css from './templates.module.css'
import { useTemplateCheck } from './useTemplateCheck'

interface Imported {
  names: string[]
  files: TemplateFiles
}

export function NewTemplateDialog({ onClose }: { onClose: () => void }) {
  const formId = useId()
  const navigate = useNavigate()
  const [details, setDetails] = useState<Details>({ name: '', description: '', category: '' })
  const [start, setStart] = useState<'blank' | 'import'>('blank')
  const [imported, setImported] = useState<Imported | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const { form, errors, show, clear, fromServer } = useFieldErrors()
  const create = useAction(api.templates.create, {
    onSuccess: ({ id }) => void navigate({ to: '/templates/$templateId/edit', params: { templateId: id } }),
    onError: fromServer,
  })
  const submit = () => {
    if (create.isPending || show(detailProblems(details))) return
    if (start === 'import' && !imported) return setFileError('Choose your files first.')
    create.mutate({ ...cleanDetails(details), ...(start === 'import' && imported ? { files: imported.files } : {}) })
  }
  return (
    <Dialog
      open
      onClose={onClose}
      title="New template"
      lightDismiss={false}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={create.isPending}>
            Create template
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
          submit()
        }}
      >
        <TemplateFields value={details} onChange={setDetails} errors={errors} clear={clear} />
        <fieldset className={css.start}>
          <legend>Start with</legend>
          <Radio name={`${formId}-start`} label="A blank page" hint="A short working example you can build on." checked={start === 'blank'} onChange={() => setStart('blank')} />
          <Radio
            name={`${formId}-start`}
            label="Your own files"
            hint="One HTML file, with one CSS and one JavaScript file if you have them."
            checked={start === 'import'}
            onChange={() => setStart('import')}
          />
        </fieldset>
        {start === 'import' && (
          <ImportFiles
            imported={imported}
            error={fileError}
            onChange={(next, error) => {
              setImported(next)
              setFileError(error)
            }}
          />
        )}
      </form>
    </Dialog>
  )
}

interface ImportProps {
  imported: Imported | null
  error: string | null
  onChange: (imported: Imported | null, error: string | null) => void
}
function ImportFiles({ imported, error, onChange }: ImportProps) {
  const input = useRef<HTMLInputElement>(null)
  const check = useTemplateCheck(imported?.files ?? null)
  const read = async (chosen: File[]) => {
    if (chosen.length === 0) return
    const picked = pickFiles(chosen)
    if (!picked.ok) return onChange(null, picked.message)
    try {
      onChange({ names: chosen.map((f) => f.name), files: await readFiles(picked.files) }, null)
    } catch {
      onChange(null, 'These files couldn’t be read. Choose them again.')
    }
  }
  const count = check.issues.length
  return (
    <div className={css.import}>
      <input
        ref={input}
        type="file"
        multiple
        accept=".html,.htm,.css,.js,.mjs"
        hidden
        aria-label="Template files"
        onChange={(e) => {
          void read([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
      <div className={css.importRow}>
        <Button icon={<FileUp size={16} aria-hidden />} onClick={() => input.current?.click()}>
          {imported ? 'Choose other files' : 'Choose files'}
        </Button>
        {imported && <span>{imported.names.join(', ')}</span>}
      </div>
      {error && (
        <p role="alert" className={css.error}>
          {error}
        </p>
      )}
      {imported && (
        <div role="status">
          {check.failed ? (
            <p>These files couldn’t be checked. You can still create the template and check it in the editor.</p>
          ) : !check.current ? (
            <p>Checking the files…</p>
          ) : count === 0 ? (
            <p>No problems found.</p>
          ) : (
            <>
              <p>
                {plural(count, 'thing')} to look at. You can create the template now and fix {count === 1 ? 'it' : 'them'} in the editor.
              </p>
              <IssueList issues={check.issues} />
            </>
          )}
        </div>
      )}
    </div>
  )
}
