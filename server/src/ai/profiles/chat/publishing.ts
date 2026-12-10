import { MAX, type Id, type PageLink, type PublishInput, type Visibility } from '@pageflow/shared'
import { z } from 'zod'
import type { Actor } from '../../../http/context'
import { workspaceSettings } from '../../../members/settings'
import type { Services } from '../../../services'
import { isPast } from '../../../util'
import { defineTool, ToolError, type AnyTool } from '../../contract'
import { ask, call, id, projectRef, rev } from '../access'
import { rows } from '../details'
import { checkLines, getProject } from '../page'
import { dataPart, day, output, plural, untrusted } from '../text'

const project = id.describe('Project id')
const address = {
  slug: z.string().min(1).max(MAX.slug).optional().describe('Last part of the address: lowercase letters, numbers and hyphens'),
  visibility: z.enum(['public', 'private']).optional(),
  noindex: z.boolean().optional().describe('True keeps the page out of search engines'),
}
type Address = { [K in keyof PublishInput]?: PublishInput[K] | undefined }

const WHO: Record<Visibility, string> = { public: 'Public, anyone can open it', private: 'Private, members and share links' }
const searchText = (noindex: boolean) => (noindex ? 'Asked not to list the page' : 'May list the page')

export function publishingTools(s: Services): AnyTool[] {
  const get = (actor: Actor, projectId: Id) => getProject(s, actor, projectId)
  const shown = (o: Pick<PublishInput, 'slug' | 'visibility'>) => `${s.config[o.visibility].host}/${o.slug}`
  const about = (actor: Actor, projectId: Id, detail: string) => ({ detail, target: projectRef(get(actor, projectId)) })

  function linkOf(actor: Actor, projectId: Id): PageLink {
    const link = ask(s, actor, 'publishing.get', projectId)
    if (!link) throw new ToolError('This page was never published, so it has no link yet.')
    return link
  }
  function assertSlug(actor: Actor, projectId: Id, slug: string): void {
    const { ok, reason } = ask(s, actor, 'publishing.checkSlug', projectId, slug)
    if (!ok) throw new ToolError(`The link “${slug}” can’t be used. ${reason}`)
  }
  /** Everything the member didn't mention stays as it is. New pages start private. */
  function wanted(actor: Actor, projectId: Id, args: Address): PublishInput {
    const now = ask(s, actor, 'publishing.get', projectId)
    const visibility = args.visibility ?? now?.visibility ?? 'private'
    return { slug: args.slug ?? ask(s, actor, 'publishing.suggestSlug', projectId), visibility, noindex: args.noindex ?? now?.noindex ?? visibility === 'private' }
  }
  const stateText = (link: PageLink) => `${link.live ? `Live with revision ${link.live.rev}` : 'Offline'} at ${link.url}. ${WHO[link.visibility]}. Search engines: ${searchText(link.noindex).toLowerCase()}.`
  const daysFor = (given: number | undefined) => given ?? workspaceSettings(s.db).shareLinkDays

  return [
    defineTool({
      name: 'read_publishing', effect: 'read', input: { project },
      description: 'A page’s link, who can open it, its published versions and its share links.',
      label: () => 'Reading the page’s link',
      run: (args, { actor }) => {
        const p = get(actor, args.project)
        const link = ask(s, actor, 'publishing.get', args.project)
        if (!link) return output(`Never published. The page is at revision ${p.rev}. Suggested link: ${ask(s, actor, 'publishing.suggestSlug', args.project)}.`, about(actor, args.project, 'Never published'))
        const lines = [
          'Published versions:',
          ...link.publications.map((v) => `- ${v.id}: revision ${v.rev}, ${day(v.createdAt)}${v.live ? ', live' : ''}`),
          'Share links:',
          ...(link.shareLinks.length ? link.shareLinks.map((l) => `- ${l.id}: ${l.label}, ${l.revokedAt ? 'revoked' : isPast(l.expiresAt) ? 'expired' : `works until ${day(l.expiresAt)}`}`) : ['- none']),
        ]
        return output(`${stateText(link)}${link.hasChanges ? ` The page is at revision ${p.rev}, which isn’t published yet.` : ''}\n${dataPart('page link', lines)}\nThe address of an existing share link can’t be shown again.`, about(actor, args.project, link.live ? link.displayUrl : 'Offline'))
      },
    }),
    defineTool({
      name: 'publish_page', effect: 'publish', input: { project, rev: rev.describe('Page revision to publish, from read_page'), ...address },
      description: 'Puts the page’s current revision online. What you leave out stays as it is; a first publish is private with a suggested link. Always asks the member.',
      label: () => 'Publishing the page',
      target: (args, { actor }) => {
        const p = get(actor, args.project)
        if (p.rev !== args.rev) throw new ToolError(`The page is at revision ${p.rev} now, not ${args.rev}, so nothing was done. Look at it again first.`)
        if (p.status !== 'ready') {
          const problem = `This page isn’t ready to be published. State: ${p.status.replace('_', ' ')}.`
          throw new ToolError(`${problem}${p.checks.length ? `\n${untrusted('page checks', checkLines(p.checks))}` : ''}`, problem)
        }
        assertSlug(actor, p.id, wanted(actor, p.id, args).slug)
        return projectRef(p)
      },
      confirm: (args, { actor }) => {
        const p = get(actor, args.project)
        const now = ask(s, actor, 'publishing.get', p.id)
        const next = wanted(actor, p.id, args)
        return {
          title: `${now?.live ? 'Publish the changes to' : 'Publish'} “${p.name}”?`, confirmLabel: 'Publish',
          details: rows([
            { label: 'Link', value: shown(next) },
            ...(now && now.slug !== next.slug ? [{ label: 'Old link', value: `${now.slug} leads to the new one` }] : []),
            { label: 'Visibility', value: WHO[next.visibility] },
            { label: 'Search engines', value: searchText(next.noindex) },
            { label: 'Version', value: `Revision ${p.rev}${now?.live ? `, replaces revision ${now.live.rev}` : ''}` },
          ]),
        }
      },
      run: async (args, { actor }) => {
        // The service refuses a page that changes while it is being published.
        const link = await call(s, actor, 'publishing.publish', args.project, wanted(actor, args.project, args))
        return output(`Published. ${stateText(link)}`, about(actor, args.project, link.displayUrl))
      },
    }),
    defineTool({
      name: 'update_link', effect: 'publish', input: { project, ...address },
      description: 'Changes a published page’s address, who can open it, or search engines, without publishing new content. Always asks the member.',
      label: () => 'Changing the page’s link',
      target: (args, { actor }) => {
        const now = linkOf(actor, args.project)
        const next = wanted(actor, args.project, args)
        if (next.slug === now.slug && next.visibility === now.visibility && next.noindex === now.noindex) throw new ToolError('The link already is like this.')
        assertSlug(actor, args.project, next.slug)
        return projectRef(get(actor, args.project))
      },
      confirm: (args, { actor }) => {
        const now = linkOf(actor, args.project)
        const next = wanted(actor, args.project, args)
        return {
          title: `Change the link of “${get(actor, args.project).name}”?`, confirmLabel: 'Change link',
          details: rows([
            ...(shown(now) === shown(next) ? [{ label: 'Link', value: shown(now) }] : [{ label: 'Old link', value: shown(now) }, { label: 'New link', value: shown(next) }]),
            { label: 'Visibility', value: `${WHO[next.visibility]}${now.visibility === next.visibility ? '' : '. This changes immediately'}` },
            { label: 'Search engines', value: searchText(next.noindex) },
            { label: 'Page', value: now.live ? 'Live' : 'Offline, and stays offline' },
          ]),
        }
      },
      run: (args, { actor }) => {
        const link = ask(s, actor, 'publishing.updateLink', args.project, wanted(actor, args.project, args))
        return output(`Changed. ${stateText(link)}`, about(actor, args.project, link.displayUrl))
      },
    }),
    defineTool({
      name: 'unpublish_page', effect: 'publish', input: { project },
      description: 'Takes a page offline. Always asks the member.',
      label: () => 'Taking the page offline',
      target: (args, { actor }) => {
        if (!linkOf(actor, args.project).live) throw new ToolError('This page is already offline.')
        return projectRef(get(actor, args.project))
      },
      confirm: (args, { actor }) => {
        const now = linkOf(actor, args.project)
        return {
          title: `Unpublish “${get(actor, args.project).name}”?`, confirmLabel: 'Unpublish',
          details: rows([{ label: 'Link', value: now.displayUrl }, { label: now.visibility === 'public' ? 'Public page' : 'Private page', value: 'Goes offline immediately' }, { label: 'Visitors', value: 'See “page not available”' }]),
        }
      },
      run: (args, { actor }) => {
        const link = ask(s, actor, 'publishing.unpublish', args.project)
        return output('The page is offline. Its link is kept for when it is published again.', about(actor, args.project, link.displayUrl))
      },
    }),
    defineTool({
      name: 'rollback_page', effect: 'publish', input: { project, publication: id.describe('Published version id from read_publishing') },
      description: 'Puts an earlier published version online. The project’s own content stays the same. Always asks the member.',
      label: () => 'Going back to an earlier version',
      target: (args, { actor }) => {
        const old = linkOf(actor, args.project).publications.find((v) => v.id === args.publication)
        if (!old) throw new ToolError('This page has no published version with that id.')
        if (old.live) throw new ToolError('This version is already live.')
        return projectRef(get(actor, args.project))
      },
      confirm: (args, { actor }) => {
        const now = linkOf(actor, args.project)
        const old = now.publications.find((v) => v.id === args.publication)
        return {
          title: `Put an earlier version of “${get(actor, args.project).name}” online?`, confirmLabel: 'Put online',
          details: rows([
            { label: 'Link', value: now.displayUrl },
            { label: 'Visibility', value: WHO[now.visibility] },
            { label: 'Version', value: `Revision ${old?.rev}, published ${old ? day(old.createdAt) : ''}` },
            { label: 'Live now', value: now.live ? `Revision ${now.live.rev}, replaced immediately` : 'Nothing. The page goes online' },
          ]),
        }
      },
      run: (args, { actor }) => {
        const link = ask(s, actor, 'publishing.rollback', args.project, args.publication)
        return output(`Done. ${stateText(link)}`, about(actor, args.project, link.displayUrl))
      },
    }),
    defineTool({
      name: 'create_share_link', effect: 'publish', input: { project, label: z.string().min(1).max(MAX.shareLabel).optional().describe('Who it is for'), days: z.number().int().min(1).max(90).optional().describe('Default: the workspace’s setting') },
      description: 'Creates a secret link that opens a private live page without signing in. Always asks the member.',
      label: () => 'Creating a share link',
      target: (args, { actor }) => {
        const now = linkOf(actor, args.project)
        if (!now.live) throw new ToolError('This page is offline, so a share link wouldn’t open anything. Publish it first.')
        if (now.visibility === 'public') throw new ToolError(`This page is public, so it needs no share link. Anyone can open ${now.url}.`)
        return projectRef(get(actor, args.project))
      },
      confirm: (args, { actor }) => ({
        title: `Create a share link for “${get(actor, args.project).name}”?`, confirmLabel: 'Create link',
        details: rows([
          { label: 'Opens', value: linkOf(actor, args.project).displayUrl },
          { label: 'Who can open it', value: 'Anyone who has the link, without signing in' },
          { label: 'Label', value: args.label ?? 'From chat' },
          { label: 'Expires', value: `In ${plural(daysFor(args.days), 'day')}` },
        ]),
      }),
      run: (args, { actor }) => {
        const made = ask(s, actor, 'publishing.createShareLink', args.project, { label: args.label ?? 'From chat', days: daysFor(args.days) })
        // Whoever has the address can open the page, and what a model gets is stored in several places.
        return output(
          `Created share link ${made.id}, which works until ${day(made.expiresAt)}. Its address is secret, so you don’t get it. The member sees it under this step for a few minutes. Tell them to copy it from there now, because it can’t be shown again. If they miss it, revoke this link and create another.`,
          { ...about(actor, args.project, made.label), once: made.url },
        )
      },
    }),
    defineTool({
      name: 'revoke_share_link', effect: 'destructive', input: { project, link: id.describe('Share link id from read_publishing') },
      description: 'Stops a share link from working. Always asks the member.',
      label: () => 'Revoking the share link',
      target: (args, { actor }) => {
        const found = linkOf(actor, args.project).shareLinks.find((l) => l.id === args.link)
        if (!found) throw new ToolError('This page has no share link with that id.')
        if (found.revokedAt) throw new ToolError('This share link is already revoked.')
        return projectRef(get(actor, args.project))
      },
      confirm: (args, { actor }) => ({
        title: `Revoke a share link of “${get(actor, args.project).name}”?`, confirmLabel: 'Revoke link',
        details: rows([{ label: 'Share link', value: linkOf(actor, args.project).shareLinks.find((l) => l.id === args.link)?.label ?? '' }, { label: 'People who have it', value: 'Can’t open the page with it any more' }]),
      }),
      run: (args, { actor }) => {
        ask(s, actor, 'publishing.revokeShareLink', args.project, args.link)
        return output('Revoked.', about(actor, args.project, 'Revoked'))
      },
    }),
  ]
}
