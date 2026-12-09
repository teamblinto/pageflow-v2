import type { Id } from '@pageflow/shared'
import { SIGNED_MS } from '../preview/pages'
import type { Services } from '../services'
import { SLUG, type LivePage, type PageLinks } from './links'

/** Who was let in. Both can lose access before the address expires. */
type Guest = { user: Id } | { share: Id }
interface Claims {
  guest: Guest
  projectId: Id
  publicationId: Id
  slug: string
}

/** Short-lived addresses for private pages. Holding one isn't enough: every request asks again. */
export class SignedPages {
  constructor(
    private readonly s: Services,
    private readonly links: PageLinks,
  ) {}

  url(page: LivePage, guest: Guest, ttlMs = SIGNED_MS): string {
    const claims: Claims = { guest, projectId: page.projectId, publicationId: page.publicationId, slug: page.slug }
    return `${this.s.config.private.origin}/_v/${this.s.signer.sign('page', claims, Math.min(ttlMs, SIGNED_MS)).token}/`
  }
  /** The page as it is now, or null when this address or its holder may no longer see it. */
  open(token: string): { page: LivePage; current: boolean; renew: () => string } | null {
    const claims = this.s.signer.verify<Claims & { exp: number }>('page', token)
    if (!claims || !this.#welcome(claims)) return null
    const page = this.links.liveProject(claims.projectId)
    if (!page) return null
    return {
      page,
      current: page.visibility === 'private' && page.publicationId === claims.publicationId,
      // For a copy published since. It doesn't buy any extra time, and leads back to the same link, where a guest's cookie is.
      renew: () => this.url({ ...page, slug: claims.slug }, claims.guest, claims.exp - Date.now()),
    }
  }
  #welcome({ guest, projectId }: Claims): boolean {
    return 'user' in guest ? this.s.users.find(guest.user) !== undefined : this.links.shareById(guest.share)?.project_id === projectId
  }
}

/**
 * The link an address was made for. It isn't verified, because reloading a tab after
 * ten minutes is normal. It may only lead back to the link, where access is checked again.
 */
export function expiredSlug(token: string): string | null {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8')) as Partial<Claims> | null
    return claims?.guest && typeof claims.slug === 'string' && SLUG.test(claims.slug) ? claims.slug : null
  } catch {
    return null
  }
}
