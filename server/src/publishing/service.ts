import { ApiError, renderPublished, slotText, type Id, type PageCheck, type PageLink, type ProjectStatus, type PublishInput } from '@pageflow/shared'
import { invalid, notFound } from '../http/errors'
import type { Actor } from '../http/context'
import { mediaIn, nestingChecked } from '../preview/pages'
import type { Services } from '../services'
import { DAY, isoIn, newId, nowIso, randomToken, sha256 } from '../util'
import { PageLinks, toShareLink } from './links'
import { publicationBase } from './publications'

interface ProjectRow {
  id: Id
  name: string
  status: ProjectStatus
  rev: number
  checked_rev: number
  checks: string
}

export function createPublishing(s: Services): Services['publishing'] {
  const { db, bus, audit } = s
  const links = new PageLinks(s)

  const project = (projectId: Id): ProjectRow => {
    const row = db.one<ProjectRow>('SELECT id, name, status, rev, checked_rev, checks FROM projects WHERE id = ? AND deleted_at IS NULL', projectId)
    if (!row) throw notFound('project')
    return row
  }
  const view = (projectId: Id): PageLink => {
    const link = links.view(projectId)
    if (!link) throw new ApiError('not_found', 'This page isn’t published.')
    return link
  }
  const record = (actor: Actor, action: string, projectId: Id, data: Record<string, unknown> = {}) => audit.record(actor.userId, action, { kind: 'project', id: projectId }, data)
  const announce = (projectId: Id) => {
    bus.change('publishing', projectId)
    bus.change('projects', projectId)
  }
  const goLive = (projectId: Id, publicationId: Id | null) => db.run('UPDATE page_links SET live_publication_id = ?, updated_at = ? WHERE project_id = ?', publicationId, nowIso(), projectId)

  const assertReady = (row: ProjectRow) => {
    if (row.status === 'building') throw new ApiError('invalid', 'Wait for the build to finish.')
    const checks = JSON.parse(row.checks) as PageCheck[]
    if (row.status !== 'ready' || checks.some((check) => check.severity === 'error')) throw new ApiError('invalid', 'Fix the page checks before publishing.')
  }
  const changeLink = (actor: Actor, projectId: Id, patch: Partial<PublishInput>) => {
    const link = links.require(projectId)
    if (patch.slug !== undefined && patch.slug !== link.slug) {
      links.rename(projectId, link.slug, patch.slug)
      record(actor, 'page.link_changed', projectId, { from: link.slug, to: patch.slug })
    }
    if (patch.visibility && patch.visibility !== link.visibility) record(actor, 'page.visibility_changed', projectId, { from: link.visibility, to: patch.visibility })
    db.run('UPDATE page_links SET visibility = ?, noindex = ?, updated_at = ? WHERE project_id = ?', patch.visibility ?? link.visibility, patch.noindex ?? link.noindex === 1, nowIso(), projectId)
  }

  /** The finished page as a row. Nobody could have written its id into the content, because it is made here. */
  const saveCopy = (actor: Actor, row: ProjectRow): Id => {
    const { content, version } = s.projects.revision(row.id, row.rev)
    const id = newId('pub')
    const base = publicationBase(id)
    const html = nestingChecked(() => renderPublished(version.files, content, base))
    const media = mediaIn(html, `${base}media/`).filter((name) => s.media.find(name)?.mime.startsWith('image/'))
    db.insert('publications', {
      id,
      project_id: row.id,
      rev: row.rev,
      title: slotText(content.slots['meta.title']) || row.name,
      html,
      css: version.files['styles.css'],
      js: version.files['script.js'],
      media: JSON.stringify(media),
      created_by: actor.userId,
      created_at: nowIso(),
    })
    return id
  }

  return {
    get(_actor, projectId) {
      project(projectId)
      return links.view(projectId)
    },
    suggestSlug(_actor, projectId) {
      const { name } = project(projectId)
      return links.row(projectId)?.slug ?? links.suggest(projectId, name)
    },
    checkSlug(_actor, projectId, slug) {
      project(projectId)
      const reason = links.problem(projectId, slug)
      return { ok: reason === null, reason }
    },

    async publish(actor, projectId, input) {
      const before = project(projectId)
      if (before.status === 'building') assertReady(before)
      links.assertFree(projectId, input.slug)
      try {
        await s.previews.ensureChecked(projectId)
      } catch (e) {
        if (e instanceof ApiError && e.code === 'network') throw new ApiError('network', 'The page couldn’t be checked, so nothing was published. Try again in a few minutes.')
        throw e
      }
      return db.tx(() => {
        // Checking takes a moment. Only what the member was looking at may go live.
        const row = project(projectId)
        if (row.rev !== before.rev || row.checked_rev !== row.rev) throw new ApiError('conflict', 'The page changed while it was being published. Look at it again, then publish.')
        assertReady(row)
        if (links.row(projectId)) changeLink(actor, projectId, input)
        else {
          links.assertFree(projectId, input.slug)
          const now = nowIso()
          db.insert('page_links', { project_id: projectId, slug: input.slug, visibility: input.visibility, noindex: input.noindex, live_publication_id: null, created_at: now, updated_at: now })
        }
        const publicationId = saveCopy(actor, row)
        goLive(projectId, publicationId)
        record(actor, 'page.published', projectId, { publicationId, rev: row.rev, slug: input.slug, visibility: input.visibility })
        announce(projectId)
        return view(projectId)
      })
    },
    updateLink: (actor, projectId, patch) =>
      db.tx(() => {
        project(projectId)
        changeLink(actor, projectId, patch)
        announce(projectId)
        return view(projectId)
      }),
    /** Also called while a project is being deleted, inside that transaction. It must stay synchronous. */
    unpublish: (actor, projectId) =>
      db.tx(() => {
        if (links.require(projectId).live_publication_id) {
          goLive(projectId, null)
          record(actor, 'page.unpublished', projectId)
          announce(projectId)
        }
        return view(projectId)
      }),
    rollback: (actor, projectId, publicationId) =>
      db.tx(() => {
        project(projectId)
        links.require(projectId)
        const found = db.one<{ rev: number }>('SELECT rev FROM publications WHERE id = ? AND project_id = ?', publicationId, projectId)
        if (!found) throw new ApiError('not_found', 'This version doesn’t exist.')
        goLive(projectId, publicationId)
        record(actor, 'page.rolled_back', projectId, { publicationId, rev: found.rev })
        announce(projectId)
        return view(projectId)
      }),

    createShareLink(actor, projectId, input) {
      if (!Number.isInteger(input.days) || input.days < 1 || input.days > 90) throw invalid({ days: 'Choose between 1 and 90 days.' })
      const token = randomToken()
      return db.tx(() => {
        project(projectId)
        const { slug } = links.require(projectId)
        const row = { id: newId('sh'), project_id: projectId, label: input.label.trim() || 'Share link', created_by: actor.userId, created_at: nowIso(), expires_at: isoIn(input.days * DAY), revoked_at: null }
        db.insert('share_links', { ...row, token_hash: sha256(token) })
        record(actor, 'share_link.created', projectId, { shareLinkId: row.id, days: input.days })
        bus.change('publishing', projectId)
        return { ...toShareLink(row), url: `${links.url({ visibility: 'private', slug })}?share=${token}` }
      })
    },
    revokeShareLink: (actor, projectId, shareLinkId) =>
      db.tx(() => {
        project(projectId)
        if (!db.run('UPDATE share_links SET revoked_at = ? WHERE id = ? AND project_id = ? AND revoked_at IS NULL', nowIso(), shareLinkId, projectId)) return
        record(actor, 'share_link.revoked', projectId, { shareLinkId })
        bus.change('publishing', projectId)
      }),
  }
}
