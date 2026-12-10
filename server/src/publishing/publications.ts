import { createHash } from 'node:crypto'
import type { Id } from '@pageflow/shared'
import { attr, parseDocument, textOf, walk } from '@pageflow/shared/dom'
import { RecentCache } from '../preview/cache'
import type { Services } from '../services'
import { nestingChecked } from '../templates/fit'

/** Where a published page finds its files on the public host. The private host puts a signed address there instead. */
export const publicationBase = (id: Id): string => `/_p/${id}/`

export interface PublishedCopy {
  id: Id
  html: string
  css: string
  js: string
  media: ReadonlySet<string>
  /** `'sha256-…'` for every script inside the HTML, because the policy allows no others. */
  inlineScripts: string[]
  /** Where forms on the page may send their answers. */
  formTargets: string[]
}

/** `https://example.com/path` in the form a policy understands, or null for anything that isn't HTTPS. */
function formTarget(action: string | null): string | null {
  if (!action || !URL.canParse(action)) return null
  const url = new URL(action)
  return url.protocol === 'https:' ? `${url.origin}${url.pathname.replace(/[;,]/g, encodeURIComponent)}` : null
}

/** Saved copies never change, so reading and parsing one happens once while it is in use. */
export class Publications {
  readonly #recent = new RecentCache<PublishedCopy>(32, 48 * 1024 * 1024, (p) => (p.html.length + p.css.length + p.js.length) * 2)
  constructor(private readonly s: Services) {}

  /** Says nothing about who may see it. Ask `PageLinks` first, every time. */
  get(id: Id): PublishedCopy {
    return this.#recent.get(id, () => this.#load(id))
  }
  #load(id: Id): PublishedCopy {
    const row = this.s.db.one<{ html: string; css: string; js: string; media: string }>('SELECT html, css, js, media FROM publications WHERE id = ?', id)
    if (!row) throw new Error(`Publication ${id} is live but doesn’t exist.`)
    const inlineScripts = new Set<string>()
    const formTargets = new Set<string>()
    walk(nestingChecked(() => parseDocument(row.html)), (el) => {
      if (el.tagName === 'script' && attr(el, 'src') === null) inlineScripts.add(`'sha256-${createHash('sha256').update(textOf(el)).digest('base64')}'`)
      for (const action of [el.tagName === 'form' ? attr(el, 'action') : null, attr(el, 'formaction')]) {
        const target = formTarget(action)
        if (target) formTargets.add(target)
      }
    })
    return { id, html: row.html, css: row.css, js: row.js, media: new Set(JSON.parse(row.media) as string[]), inlineScripts: [...inlineScripts], formTargets: [...formTargets] }
  }
}
