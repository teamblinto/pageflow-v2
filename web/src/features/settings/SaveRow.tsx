import { Button } from '@/ui/Button'
import css from './settings.module.css'

interface SaveRowProps {
  label?: string
  dirty: boolean
  saving: boolean
  saved: boolean
}
/** Submit button with the state of the form beside it. */
export const SaveRow = ({ label = 'Save changes', dirty, saving, saved }: SaveRowProps) => (
  <div className={css.saveRow}>
    <Button type="submit" variant="primary" disabled={!dirty && !saving} loading={saving}>
      {label}
    </Button>
    <span role="status">{saving ? 'Saving' : dirty ? 'Not saved yet' : saved ? 'Saved' : ''}</span>
  </div>
)
