import type { User } from '@pageflow/shared'
import { useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { keys, queryClient } from '@/api/queries'
import { isServerPath } from './next'

/** Makes a change of account visible at once. The query client then drops what the last one loaded. */
export function setSessionUser(user: User | null): void {
  // A question that is still under way would bring back the answer from before.
  void queryClient.cancelQueries({ queryKey: keys.me })
  queryClient.setQueryData(keys.me, user)
}

/** Goes to `next` as soon as `when` is true. `next` is an address on this site, with any search part. */
export function useLeaveTo(next: string, when: boolean): void {
  const { history } = useRouter()
  useEffect(() => {
    if (!when) return
    if (isServerPath(next)) location.replace(next)
    else history.replace(next)
  }, [history, next, when])
}
