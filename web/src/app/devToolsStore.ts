const EVENT = 'pf-dev-tools'
export const openDevTools = () => window.dispatchEvent(new Event(EVENT))
export function onOpenDevTools(fn: () => void): () => void {
  window.addEventListener(EVENT, fn)
  return () => window.removeEventListener(EVENT, fn)
}
