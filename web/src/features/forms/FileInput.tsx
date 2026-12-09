import { ApiError, type AnswerValue, type FileAnswer } from '@pageflow/shared'
import { X } from 'lucide-react'
import { useRef, useState } from 'react'
import { cx } from '@/lib/cx'
import { formatBytes } from '@/lib/format'
import { Button, IconButton } from '@/ui/Button'
import type { ControlProps } from '@/ui/Field'
import { FILE_HINT, FILE_TYPES, fileProblem, MAX_FILES } from './answers'
import type { AnswerChange, Upload } from './QuestionInput'
import css from './respondent.module.css'

interface Waiting {
  id: number
  file: File
  error: string | null
  canRetry: boolean
}
interface FileInputProps {
  control: ControlProps
  value: AnswerValue
  onChange: (next: AnswerChange) => void
  upload: Upload
  onUploading?: ((delta: number) => void) | undefined
}
const asFiles = (value: AnswerValue) => (Array.isArray(value) ? value.filter((v): v is FileAnswer => typeof v !== 'string') : [])

let nextId = 0
export function FileInput({ control, value, onChange, upload, onUploading }: FileInputProps) {
  const files = asFiles(value)
  const input = useRef<HTMLInputElement>(null)
  const removed = useRef(new Set<number>())
  const [waiting, setWaiting] = useState<Waiting[]>([])
  const [message, setMessage] = useState('')
  const [over, setOver] = useState(false)

  const send = async (item: Waiting) => {
    setWaiting((all) => all.map((w) => (w.id === item.id ? { ...w, error: null } : w)))
    onUploading?.(1)
    try {
      const uploaded = await upload(item.file)
      if (removed.current.has(item.id)) return
      onChange((current) => [...asFiles(current), uploaded])
      setWaiting((all) => all.filter((w) => w.id !== item.id))
      setMessage(`${item.file.name} added`)
    } catch (error) {
      const known = error instanceof ApiError ? error : null
      setWaiting((all) => all.map((w) => (w.id === item.id ? { ...w, error: known?.message ?? 'This file didn’t upload.', canRetry: known?.code !== 'invalid' } : w)))
    } finally {
      onUploading?.(-1)
    }
  }
  const add = (list: FileList) => {
    const room = MAX_FILES - files.length - waiting.filter((w) => !w.error).length
    const picked = [...list].map((file, i): Waiting => ({ id: ++nextId, file, error: i < room ? fileProblem(file) : `You can add up to ${MAX_FILES} files.`, canRetry: false }))
    // Earlier refusals have been read by now.
    setWaiting((all) => [...all.filter((w) => !w.error || w.canRetry), ...picked])
    for (const item of picked) if (!item.error) void send(item)
  }
  const focusInput = () => input.current?.focus()

  return (
    <div
      className={cx(css.files, over && css.over)}
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        add(e.dataTransfer.files)
      }}
    >
      <div className={css.pick}>
        <input
          {...control}
          aria-describedby={[control['aria-describedby'], `${control.id}-limits`].filter(Boolean).join(' ')}
          ref={input}
          type="file"
          multiple
          accept={FILE_TYPES}
          className="sr-only"
          onChange={(e) => {
            if (e.target.files) add(e.target.files)
            // Lets the same file be chosen again after it was removed.
            e.target.value = ''
          }}
        />
        <label htmlFor={control.id} className={css.pickButton}>
          Choose files
        </label>
        <p id={`${control.id}-limits`} className={css.hint}>
          {FILE_HINT}
        </p>
      </div>
      {files.length + waiting.length > 0 && (
        <ul className={css.fileList}>
          {files.map((file, i) => (
            <li key={`${i}-${file.name}`}>
              <span className={css.fileName}>{file.name}</span>
              <span className={css.hint}>{formatBytes(file.size)}</span>
              <IconButton
                size="sm"
                label={`Remove ${file.name}`}
                onClick={() => {
                  onChange((current) => asFiles(current).filter((f) => f !== file))
                  setMessage(`${file.name} removed`)
                  focusInput()
                }}
              >
                <X size={16} aria-hidden />
              </IconButton>
            </li>
          ))}
          {waiting.map((item) => (
            <li key={item.id}>
              <span className={css.fileName}>
                {item.file.name}
                {item.error ? (
                  <span className={css.error} role="alert">
                    {item.error}
                  </span>
                ) : (
                  <progress aria-label={`Uploading ${item.file.name}`} />
                )}
              </span>
              {item.error && item.canRetry && (
                <Button
                  size="sm"
                  onClick={() => {
                    focusInput()
                    void send(item)
                  }}
                >
                  Try again
                </Button>
              )}
              <IconButton
                size="sm"
                label={item.error ? `Remove ${item.file.name}` : `Cancel ${item.file.name}`}
                onClick={() => {
                  removed.current.add(item.id)
                  setWaiting((all) => all.filter((w) => w.id !== item.id))
                  focusInput()
                }}
              >
                <X size={16} aria-hidden />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      <span role="status" className="sr-only">
        {message}
      </span>
    </div>
  )
}
