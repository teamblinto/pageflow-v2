import { ApiError, type Id, type TrashItem } from '@pageflow/shared'
import { DAY } from '../util'

const TRASH_DAYS = 30
const MAX_NAME = 120

export interface TrashRow {
  id: Id
  label: string
  deleted_at: string
  deleted_by: Id
}
export const trashItem = (kind: TrashItem['kind'], row: TrashRow): TrashItem => ({
  kind,
  id: row.id,
  label: row.label,
  deletedAt: row.deleted_at,
  deletedBy: row.deleted_by,
  purgesAt: new Date(Date.parse(row.deleted_at) + TRASH_DAYS * DAY).toISOString(),
})
export const alreadyGone = () => new ApiError('not_found', 'This item is already gone.')

/** Lower is better: the name starts with it, a word does, or it is somewhere inside. -1 is no match. */
function rank(name: string, text: string): number {
  const at = name.indexOf(text)
  return at <= 0 ? at : name.includes(` ${text}`) ? 1 : 2
}
/**
 * Best matches first; equally good ones keep their order. Compared here and not with LIKE, which
 * ignores case only for plain Latin letters and gives % and _ a meaning.
 */
export function bestMatches<T extends { name: string }>(rows: T[], text: string, limit: number): T[] {
  const wanted = text.toLowerCase()
  return rows
    .map((row) => ({ row, rank: rank(row.name.toLowerCase(), wanted) }))
    .filter((m) => m.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map((m) => m.row)
}

/** At most `max` characters, and no half words unless there are no spaces. */
export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text
  const space = text.slice(0, max + 1).search(/\s\S*$/)
  // Nor half of an emoji.
  return text.slice(0, space > 0 ? space : max).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
}
export const copyName = (name: string) => `${name.slice(0, MAX_NAME - 7).trimEnd()} (copy)`
export const shortName = (name: string) => name.slice(0, MAX_NAME).trim()
