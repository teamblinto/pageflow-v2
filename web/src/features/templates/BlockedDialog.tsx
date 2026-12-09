import type { TemplateIssue } from '@pageflow/shared'
import { plural } from '@/lib/format'
import { Button } from '@/ui/Button'
import { Dialog } from '@/ui/Dialog'
import { IssueList } from './IssueList'

/** Says why the version can't be saved yet and leads to each reason. */
export function BlockedDialog({ errors, action, onClose, onOpen }: { errors: TemplateIssue[]; action: string; onClose: () => void; onOpen: (issue: TemplateIssue) => void }) {
  const count = errors.length
  return (
    <Dialog open onClose={onClose} title={`Fix ${plural(count, 'error')} first`} description={`You can ${action} once ${count === 1 ? 'this is' : 'these are'} fixed. Choose one to go to its line.`} footer={<Button onClick={onClose}>Close</Button>}>
      <IssueList issues={errors} onOpen={onOpen} />
    </Dialog>
  )
}
