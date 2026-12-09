import { SearchInput } from '@/ui/Field'
import { plural } from '@/lib/format'
import css from './lists.module.css'

export const FilterInput = ({ label, value, onChange, count }: { label: string; value: string; onChange: (value: string) => void; count: number }) => (
  <>
    <SearchInput label={label} className={css.filter} value={value} onChange={onChange} />
    <p role="status" className="sr-only">
      {value.trim() && plural(count, 'result')}
    </p>
  </>
)
