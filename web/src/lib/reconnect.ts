const listeners = new Set<() => void>()

/** Calls `fn` each time the server can be reached again after it couldn't. Returns how to stop. */
export function onReconnect(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** The API client says that the server answers again. */
export function reconnected(): void {
  for (const fn of [...listeners]) fn()
}

// A short break can fail a request without ending the live connection.
window.addEventListener('online', reconnected)
