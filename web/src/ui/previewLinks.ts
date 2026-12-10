import type { PreviewLink, PreviewSource } from '@pageflow/shared'
import { api } from '@/api'

/** The same key means the same page. */
export function pageKey(source: PreviewSource): string {
  if (source.kind === 'project') return `project:${source.projectId}:${source.rev}`
  if (source.kind === 'version') return `version:${source.versionId}${source.content ? `:${JSON.stringify(source.content)}` : ''}`
  return `files:${JSON.stringify(source.files)}`
}

/** An address has to work until the frame has loaded. */
const MARGIN_MS = 60_000
const usable = (link: PreviewLink) => Date.parse(link.expiresAt) - Date.now() > MARGIN_MS
const links = new Map<string, PreviewLink>()

/** An address for this page. Saved pages keep theirs until it's about to expire. `fresh` asks for a new one. */
export async function previewUrl(source: PreviewSource, fresh = false): Promise<string> {
  const unsaved = source.kind === 'files' || (source.kind === 'version' && source.content !== undefined)
  if (unsaved) return (await api.previews.create(source)).url
  const key = pageKey(source)
  const known = links.get(key)
  if (known && !fresh && usable(known)) return known.url
  const link = await api.previews.create(source)
  for (const [other, old] of links) if (!usable(old)) links.delete(other)
  links.set(key, link)
  return link.url
}

/** A page full of thumbnails loads a few at a time, so it stays responsive. */
const MAX_LOADING = 3
let loading = 0
const queue: (() => void)[] = []
/** Waits for a turn. Call the result when done. */
export async function takeTurn(): Promise<() => void> {
  if (loading < MAX_LOADING) loading += 1
  // The one who finishes passes the turn on.
  else await new Promise<void>((resolve) => queue.push(resolve))
  return () => {
    const next = queue.shift()
    if (next) next()
    else loading -= 1
  }
}
