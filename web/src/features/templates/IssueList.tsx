import type { TemplateIssue } from '@pageflow/shared'
import { Status } from '@/ui/Feedback'
import { FILE_LABELS } from './files'
import css from './templates.module.css'

const Issue = ({ issue }: { issue: TemplateIssue }) => (
  <>
    <Status tone={issue.severity === 'error' ? 'danger' : 'warning'}>{issue.severity === 'error' ? 'Error' : 'Warning'}</Status>
    <span className={css.issueText}>{issue.message}</span>
    <span className={css.issuePlace}>
      {FILE_LABELS[issue.file]}
      {issue.line ? `, line ${issue.line}` : ''}
    </span>
  </>
)

/** With `onOpen`, each problem leads to its line. */
export function IssueList({ issues, onOpen }: { issues: TemplateIssue[]; onOpen?: (issue: TemplateIssue) => void }) {
  return (
    <ul className={css.issues}>
      {issues.map((issue, i) => (
        <li key={i}>
          {onOpen ? (
            <button type="button" className={css.issue} onClick={() => onOpen(issue)}>
              <Issue issue={issue} />
            </button>
          ) : (
            <div className={css.issue}>
              <Issue issue={issue} />
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}
