import type { TrashItem } from '@pageflow/shared'
import { assertOwner } from '../http/context'
import type { Services } from '../services'
import { DAY, isPast } from '../util'

const MAX_RESULTS = 24

/** Search and trash over everything that can be found or deleted. The modules do the work for their own rows. */
export function createLibrary(s: Services): Pick<Services, 'search' | 'trash'> {
  const of = (kind: TrashItem['kind']) => ({ project: s.projects, form: s.forms, template: s.templates })[kind]

  function emptyTrash(): void {
    // Projects first: a template can only go completely once no project uses it.
    for (const kind of ['project', 'form', 'template'] as const) {
      const attempt = (what: string, fn: () => void) => {
        try {
          fn()
        } catch (err) {
          s.log.error('couldn’t empty part of the trash', { what, err })
        }
      }
      attempt(kind, () => {
        for (const item of of(kind).trashed()) if (isPast(item.purgesAt)) attempt(`${kind} ${item.id}`, () => of(kind).purge(null, item.id))
      })
    }
  }
  s.lifecycle.every('empty the trash', DAY, emptyTrash)

  return {
    search: {
      /** Without text this is the newest of everything, which the menus show before anyone types. */
      query(_actor, input) {
        const text = input.trim()
        const forms = s.forms.search(text, MAX_RESULTS * 2)
        return [
          ...s.projects.search(text, MAX_RESULTS),
          ...forms.filter((r) => r.kind === 'form'),
          ...s.templates.search(text, MAX_RESULTS),
          ...forms.filter((r) => r.kind === 'submission'),
        ].slice(0, MAX_RESULTS)
      },
    },
    trash: {
      list: () => [...s.projects.trashed(), ...s.forms.trashed(), ...s.templates.trashed()].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)),
      restore: (actor, kind, id) => of(kind).restore(actor, id),
      purge(actor, kind, id) {
        assertOwner(actor)
        of(kind).purge(actor, id)
      },
    },
  }
}
