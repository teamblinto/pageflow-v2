import type { User } from '@pageflow/shared'
import { useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { keys, queryClient } from '@/api/queries'

/** Makes a change of account visible at once. The query client then drops what the last one loaded. */
export const setSessionUser = (user: User | null): void => void queryClient.setQueryData(keys.me, user)

/** Goes to `next` as soon as `when` is true. `next` is an address inside the app, with any search part. */
export function useLeaveTo(next: string, when: boolean): void {
  const { history } = useRouter()
  useEffect(() => {
    if (when) history.replace(next)
  }, [history, next, when])
}
