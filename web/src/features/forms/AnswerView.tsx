import type { AnswerValue, FileAnswer, FormField } from '@pageflow/shared'
import { Download } from 'lucide-react'
import { formatBytes } from '@/lib/format'
import { AnchorButton } from '@/ui/Button'
import { isEmpty } from './answers'
import css from './response.module.css'

/** One answer, readable in full. */
export function AnswerView({ field, value }: { field: FormField; value: AnswerValue | undefined }) {
  if (value === undefined || value === null || isEmpty(value)) return <p className={css.empty}>No answer</p>
  if (typeof value === 'string') return <p className={css.text}>{linked(field, value)}</p>
  return (
    <ul className={css.items}>
      {value.map((item, i) => (
        <li key={i}>{typeof item === 'string' ? item : <FileView file={item} />}</li>
      ))}
    </ul>
  )
}

function linked(field: FormField, value: string) {
  // Clients type these, so only web links become links.
  if (field.type === 'url' && /^https?:\/\//i.test(value))
    return (
      <a href={value} target="_blank" rel="noreferrer nofollow" className="text-link">
        {value}
      </a>
    )
  if (field.type === 'email') return <a href={`mailto:${encodeURIComponent(value).replace('%40', '@')}`} className="text-link">{value}</a>
  if (field.type === 'phone') return <a href={`tel:${value.replace(/[^\d+]/g, '')}`} className="text-link">{value}</a>
  if (field.type === 'date' && !Number.isNaN(Date.parse(value)))
    return new Date(`${value}T00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  return value
}

const FileView = ({ file }: { file: FileAnswer }) => (
  <div className={css.file}>
    {file.type.startsWith('image/') && file.url && <img src={file.url} alt={`Preview of ${file.name}`} loading="lazy" />}
    <div className={css.fileRow}>
      <span>
        {file.name} <small>{formatBytes(file.size)}</small>
      </span>
      <AnchorButton size="sm" href={file.url} download={file.name} icon={<Download size={15} aria-hidden />}>
        Download<span className="sr-only"> {file.name}</span>
      </AnchorButton>
    </div>
  </div>
)
