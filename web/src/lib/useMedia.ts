import { useSyncExternalStore } from 'react'

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (fn) => {
      const list = matchMedia(query)
      list.addEventListener('change', fn)
      return () => list.removeEventListener('change', fn)
    },
    () => matchMedia(query).matches,
  )
}
/** Single-column layouts. Matches the CSS breakpoint. */
export const useIsMobile = () => useMedia('(max-width: 47.99rem)')
