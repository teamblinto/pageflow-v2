import { Skeleton } from '@/ui/Feedback'
import css from './settings.module.css'

export const RowsSkeleton = ({ count, avatar }: { count: number; avatar?: boolean }) => (
  <div className={css.rows}>
    {Array.from({ length: count }, (_, i) => (
      <div key={i} className={css.row}>
        {avatar && <Skeleton width={32} height={32} radius="50%" />}
        <div className={css.rowLines}>
          <Skeleton width="9rem" height="0.875rem" />
          <Skeleton width="13rem" height="0.875rem" />
        </div>
        <Skeleton width="5rem" />
      </div>
    ))}
  </div>
)
