import { ApiError, type Id } from '@pageflow/shared'
import { assertOwner } from '../http/context'
import type { Library, Services } from '../services'
import { DAY, nowIso } from '../util'
import { getForm } from './rows'
import { erase } from './submissions'

const KEEP_TRASH = 30 * DAY
const UNTITLED = 'Untitled form'

/** Lower is better: the whole text starts with it, a word does, or it is somewhere inside. -1 is no match. */
function rank(label: string, text: string): number {
  const at = label.toLowerCase().indexOf(text)
  if (at <= 0) return at
  return label.toLowerCase().includes(` ${text}`) ? 1 : 2
}

export function createFormLibrary(s: Services): Library & { remove: (actor: { userId: Id }, id: Id) => void } {
  const trashedForm = (id: Id) => {
    const row = s.db.one<{ responses: number }>('SELECT (SELECT count(*) FROM submissions WHERE form_id = f.id) AS responses FROM forms f WHERE f.id = ? AND f.deleted_at IS NOT NULL', id)
    if (!row) throw new ApiError('not_found', 'This item is already gone.')
    return row
  }
  const announce = (id: Id) => {
    s.bus.change('forms', id)
    s.bus.change('trash')
  }
  return {
    /** The public link only finds forms that aren't deleted, so it stops working at once. */
    remove: (actor, id) =>
      s.db.tx(() => {
        getForm(s, id)
        s.db.run('UPDATE forms SET deleted_at = ?, deleted_by = ? WHERE id = ?', nowIso(), actor.userId, id)
        s.audit.record(actor.userId, 'form.deleted', { kind: 'form', id })
        announce(id)
      }),
    trashed: () =>
      s.db
        .all<{ id: Id; title: string; deleted_at: string; deleted_by: Id }>("SELECT id, draft ->> '$.title' AS title, deleted_at, deleted_by FROM forms WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC")
        .map((r) => ({ kind: 'form' as const, id: r.id, label: r.title.trim() || UNTITLED, deletedAt: r.deleted_at, deletedBy: r.deleted_by, purgesAt: new Date(Date.parse(r.deleted_at) + KEEP_TRASH).toISOString() })),
    restore: (actor, id) =>
      s.db.tx(() => {
        trashedForm(id)
        s.db.run('UPDATE forms SET deleted_at = NULL, deleted_by = NULL WHERE id = ?', id)
        s.audit.record(actor.userId, 'form.restored', { kind: 'form', id })
        announce(id)
      }),
    purge: (actor, id) => {
      if (actor) assertOwner(actor)
      s.db.tx(() => {
        const { responses } = trashedForm(id)
        erase(s, 'form', id)
        s.audit.record(actor?.userId ?? null, 'form.purged', { kind: 'form', id }, { responses })
        announce(id)
      })
    },
    /** Compares in JavaScript, because SQLite ignores case only for plain Latin letters. */
    search(text, limit) {
      const wanted = text.toLowerCase()
      const forms = s.db.all<{ id: Id; title: string; responses: number }>(
        `SELECT f.id, f.draft ->> '$.title' AS title, (SELECT count(*) FROM submissions WHERE form_id = f.id) AS responses FROM forms f WHERE f.deleted_at IS NULL ORDER BY f.updated_at DESC`,
      )
      const submissions = s.db.all<{ id: Id; label: string; title: string }>(
        `SELECT s.id, s.label, f.draft ->> '$.title' AS title FROM submissions s JOIN forms f ON f.id = s.form_id WHERE f.deleted_at IS NULL ORDER BY s.created_at DESC`,
      )
      return [
        ...forms.map((f) => ({ kind: 'form' as const, id: f.id, label: f.title.trim() || UNTITLED, hint: `${f.responses} ${f.responses === 1 ? 'response' : 'responses'}` })),
        ...submissions.map((r) => ({ kind: 'submission' as const, id: r.id, label: r.label, hint: r.title.trim() || UNTITLED })),
      ]
        .map((result) => ({ result, rank: rank(result.label, wanted) }))
        .filter((m) => m.rank >= 0)
        .sort((a, b) => a.rank - b.rank)
        .slice(0, limit)
        .map((m) => m.result)
    },
  }
}
