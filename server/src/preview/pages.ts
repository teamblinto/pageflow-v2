import { ApiError, readTemplate, renderPage, type Id, type PageContent, type PreviewSource, type TemplateFiles, type TemplateVersion } from '@pageflow/shared'
import { attr, parseDocument, walk } from '@pageflow/shared/dom'
import { notFound } from '../http/errors'
import type { Services } from '../services'
import { MINUTE, randomToken } from '../util'
import { HeldPages, RecentCache } from './cache'

/** How long a signed address works. An open page keeps working after that. */
export const SIGNED_MS = 10 * MINUTE
const MB = 1024 * 1024

/** What a signed preview address stands for. Unsaved pages are in memory under `id`. */
export type PreviewClaims = { user: Id } & ({ kind: 'project'; projectId: Id; rev: number } | { kind: 'version'; versionId: Id } | { kind: 'held'; id: Id })

/** Names of the uploaded images a rendered page shows, where `base` is what replaced `/media/`. */
export function mediaIn(html: string, base: string): string[] {
  const names = new Set<string>()
  walk(parseDocument(html), (el) => {
    const src = el.tagName === 'img' ? attr(el, 'src') : null
    if (src?.startsWith(base)) names.add(src.slice(base.length))
  })
  return [...names]
}

/** Runs template code through a parser that calls itself for every level. */
export function nestingChecked<T>(render: () => T): T {
  try {
    return render()
  } catch (e) {
    if (e instanceof RangeError) throw new ApiError('invalid', 'The HTML has too many elements inside each other.')
    throw e
  }
}

interface Rendered {
  /** With `marker` where the token goes. */
  html: string
  marker: string
  media: ReadonlySet<string>
}
export interface OpenPreview {
  html: () => string
  media: ReadonlySet<string>
}

/** Previews between the call that asks for one and the request that shows it. */
export class PreviewPages {
  /** Saved revisions and versions never change, so each is rendered once. */
  readonly #saved = new RecentCache<Rendered>(64, 48 * MB, (r) => r.html.length * 2)
  readonly #held = new HeldPages<Rendered>({ perUser: { entries: 16, bytes: 32 * MB }, bytes: 128 * MB })
  constructor(private readonly s: Services) {}

  create(userId: Id, source: PreviewSource): { url: string; expiresAt: string } {
    const { token, expiresAt } = this.s.signer.sign('preview', this.#claims(userId, source), SIGNED_MS)
    return { url: `${this.s.config.private.origin}/_v/${token}/`, expiresAt }
  }
  /** Null when it was made by someone who has left, or when the page is gone. */
  open(token: string): OpenPreview | null {
    const claims = this.s.signer.verify<PreviewClaims>('preview', token)
    if (!claims || !this.s.users.find(claims.user)) return null
    const page = this.#find(claims)
    // The marker was made after the content, so it can't be in there by accident or on purpose.
    return page && { html: () => page.html.replaceAll(page.marker, token), media: page.media }
  }
  removeExpired(): void {
    this.#held.removeExpired()
  }

  #claims(user: Id, source: PreviewSource): PreviewClaims {
    if (source.kind === 'project') {
      const { projectId, rev } = source
      this.s.projects.revision(projectId, rev)
      return { kind: 'project', user, projectId, rev }
    }
    if (source.kind === 'version') {
      const version = this.#version(source.versionId)
      if (!version) throw notFound('template version')
      return source.content ? { kind: 'held', user, id: this.#hold(user, version.files, source.content) } : { kind: 'version', user, versionId: version.id }
    }
    return { kind: 'held', user, id: this.#hold(user, source.files, nestingChecked(() => readTemplate(source.files['index.html'])).sample) }
  }
  #hold(user: Id, files: TemplateFiles, content: PageContent): Id {
    const page = this.#render(files, content)
    return this.#held.add(user, page, page.html.length * 2, SIGNED_MS)
  }
  #find(claims: PreviewClaims): Rendered | null {
    if (claims.kind === 'held') return this.#held.get(claims.id)
    if (claims.kind === 'version') {
      const version = this.#version(claims.versionId)
      return version && this.#saved.get(version.id, () => this.#render(version.files, version.sample))
    }
    try {
      const { content, version } = this.s.projects.revision(claims.projectId, claims.rev)
      return this.#saved.get(`${claims.projectId}:${claims.rev}`, () => this.#render(version.files, content))
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not_found') return null
      throw e
    }
  }
  /** A version made for one project goes into the trash with it. */
  #version(versionId: Id): TemplateVersion | null {
    const version = this.s.templates.findVersion(versionId)
    if (!version?.projectId) return version
    return this.s.db.one('SELECT 1 FROM projects WHERE id = ? AND deleted_at IS NULL', version.projectId) ? version : null
  }
  /**
   * Content that is still being typed may break a length rule and is shown anyway.
   * `renderPage` escapes it and leaves out every address that isn't allowed.
   */
  #render(files: TemplateFiles, content: PageContent): Rendered {
    const marker = randomToken()
    const base = `${this.s.config.private.origin}/_v/${marker}/media/`
    return nestingChecked(() => {
      const html = renderPage(files, content, base)
      return { html, marker, media: new Set(mediaIn(html, base)) }
    })
  }
}

const pages = new WeakMap<Services, PreviewPages>()
/** The private page host shows what the service made, and neither owns the other. */
export function previewPages(s: Services): PreviewPages {
  let found = pages.get(s)
  if (!found) pages.set(s, (found = new PreviewPages(s)))
  return found
}
