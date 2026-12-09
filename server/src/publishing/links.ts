import { ApiError, type Id, type PageLink, type Publication, type ShareLink, type Visibility } from '@pageflow/shared'
import { invalid } from '../http/errors'
import type { Services } from '../services'
import { isPast, nowIso, sha256 } from '../util'

/** Strict and lowercase everywhere: another spelling is another link, and there is none. */
export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const MAX_SLUG = 60
/** Words that mean something in our own addresses, now or possibly later. */
const RESERVED = new Set(['admin', 'api', 'app', 'assets', 'f', 'healthz', 'invite', 'login', 'media', 'open', 'p', 'private', 'settings', 'sign-in', 'static'])

const slugify = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
const cut = (slug: string, length: number) => slug.slice(0, length).replace(/^-+|-+$/g, '')

interface LinkRow {
  project_id: Id
  slug: string
  visibility: Visibility
  noindex: number
  live_publication_id: Id | null
}
interface ShareRow {
  id: Id
  project_id: Id
  label: string
  created_by: Id
  created_at: string
  expires_at: string
  revoked_at: string | null
}
/** A page that can be opened right now. */
export interface LivePage {
  projectId: Id
  publicationId: Id
  slug: string
  visibility: Visibility
  noindex: boolean
}

/** Reads and writes `page_links`, `old_slugs` and `share_links`. Rules about who and when are in the service. */
export class PageLinks {
  constructor(private readonly s: Services) {}

  row(projectId: Id): LinkRow | undefined {
    return this.s.db.one<LinkRow>('SELECT * FROM page_links WHERE project_id = ?', projectId)
  }
  require(projectId: Id): LinkRow {
    const row = this.row(projectId)
    if (!row) throw new ApiError('not_found', 'This page isn’t published.')
    return row
  }

  // ── Slugs ───────────────────────────────────────────────────────────────

  /** Why this project can't have this link. Its own current and earlier links are fine. */
  problem(projectId: Id, slug: string): string | null {
    if (!slug) return 'Enter a link.'
    if (slug.length > MAX_SLUG) return `Use ${MAX_SLUG} characters or fewer.`
    if (!SLUG.test(slug)) return 'Use lowercase letters, numbers and single hyphens.'
    if (RESERVED.has(slug)) return 'This link is reserved.'
    const owner = this.ownerOf(slug)
    return owner && owner !== projectId ? 'Another page uses this link.' : null
  }
  assertFree(projectId: Id, slug: string): void {
    const problem = this.problem(projectId, slug)
    if (problem) throw invalid({ slug: problem })
  }
  suggest(projectId: Id, name: string): string {
    const base = cut(slugify(name), MAX_SLUG) || 'landing-page'
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? '' : `-${n}`
      const slug = cut(base, MAX_SLUG - suffix.length) + suffix
      if (!this.problem(projectId, slug)) return slug
    }
  }
  /** The project a link belongs to, now or earlier. Pages that are offline or in the trash keep theirs. */
  ownerOf(slug: string): Id | null {
    return this.s.db.one<{ project_id: Id }>('SELECT project_id FROM page_links WHERE slug = ?1 UNION ALL SELECT project_id FROM old_slugs WHERE slug = ?1', slug)?.project_id ?? null
  }

  // ── What visitors can open ──────────────────────────────────────────────

  /** The page behind a current or earlier link, unless it is offline or deleted. */
  live(slug: string): LivePage | null {
    const projectId = SLUG.test(slug) ? this.ownerOf(slug) : null
    return projectId ? this.liveProject(projectId) : null
  }
  liveProject(projectId: Id): LivePage | null {
    const row = this.s.db.one<LinkRow>(
      'SELECT l.* FROM page_links l JOIN projects p ON p.id = l.project_id WHERE l.project_id = ? AND l.live_publication_id IS NOT NULL AND p.deleted_at IS NULL',
      projectId,
    )
    return row?.live_publication_id ? { projectId: row.project_id, publicationId: row.live_publication_id, slug: row.slug, visibility: row.visibility, noindex: row.noindex === 1 } : null
  }
  /** True only while this is what visitors of the public address get. */
  isPublic(publicationId: Id): boolean {
    const row = this.s.db.one<{ project_id: Id }>('SELECT project_id FROM page_links WHERE live_publication_id = ?', publicationId)
    return row !== undefined && this.liveProject(row.project_id)?.visibility === 'public'
  }

  // ── Share links ─────────────────────────────────────────────────────────

  #usable(row: ShareRow | undefined): ShareRow | null {
    return row && !row.revoked_at && !isPast(row.expires_at) ? row : null
  }
  shareByToken(token: string): ShareRow | null {
    return this.#usable(this.s.db.one<ShareRow>('SELECT * FROM share_links WHERE token_hash = ?', sha256(token)))
  }
  shareById(id: Id): ShareRow | null {
    return this.#usable(this.s.db.one<ShareRow>('SELECT * FROM share_links WHERE id = ?', id))
  }

  // ── Writing ─────────────────────────────────────────────────────────────

  /** Moves the page to another link. The old one redirects from now on. */
  rename(projectId: Id, from: string, to: string): void {
    const { db } = this.s
    this.assertFree(projectId, to)
    db.run('DELETE FROM old_slugs WHERE slug = ? AND project_id = ?', to, projectId)
    db.insert('old_slugs', { slug: from, project_id: projectId, created_at: nowIso() })
    db.run('UPDATE page_links SET slug = ? WHERE project_id = ?', to, projectId)
  }

  // ── What members see ────────────────────────────────────────────────────

  url(page: { visibility: Visibility; slug: string }): string {
    return `${this.s.config[page.visibility].origin}/${page.slug}`
  }
  view(projectId: Id): PageLink | null {
    const { db, config } = this.s
    const link = this.row(projectId)
    if (!link) return null
    const publications = db
      .all<{ id: Id; rev: number; created_at: string; created_by: Id }>('SELECT id, rev, created_at, created_by FROM publications WHERE project_id = ? ORDER BY created_at DESC, rowid DESC', projectId)
      .map((p): Publication => ({ id: p.id, projectId, rev: p.rev, createdAt: p.created_at, createdBy: p.created_by, live: p.id === link.live_publication_id }))
    const live = publications.find((p) => p.live) ?? null
    const rev = db.one<{ rev: number }>('SELECT rev FROM projects WHERE id = ?', projectId)?.rev
    return {
      projectId,
      slug: link.slug,
      visibility: link.visibility,
      noindex: link.noindex === 1,
      live,
      publications,
      shareLinks: db.all<ShareRow>('SELECT * FROM share_links WHERE project_id = ? ORDER BY created_at DESC, rowid DESC', projectId).map(toShareLink),
      displayUrl: `${config[link.visibility].host}/${link.slug}`,
      url: this.url(link),
      hasChanges: live !== null && live.rev !== rev,
    }
  }
}

export const toShareLink = (r: ShareRow): ShareLink => ({ id: r.id, label: r.label, createdAt: r.created_at, createdBy: r.created_by, expiresAt: r.expires_at, revokedAt: r.revoked_at })
