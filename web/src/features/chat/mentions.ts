import type { AssetKind, AssetRef, SearchResult } from '@pageflow/shared'

/**
 * A message being written. `refs` keeps everything picked so far, even when its text
 * is gone, so undo and cut-and-paste bring the link back. `activeRefs` is what gets sent.
 */
export interface Draft {
  text: string
  refs: AssetRef[]
}
export const EMPTY_DRAFT: Draft = { text: '', refs: [] }

export const KIND_LABEL: Record<AssetKind, string> = { project: 'Project', form: 'Form', template: 'Template', submission: 'Response' }

const MAX_QUERY = 60
/** What can't come before a mention: it would be an email address, a path or part of a word. */
const JOINED = /[\p{L}\p{N}_.@%+/-]/u
const WORD = /[\p{L}\p{N}_]/u

const startsMention = (text: string, at: number) => text[at] === '@' && !JOINED.test(text[at - 1] ?? ' ')

interface Span {
  start: number
  end: number
  ref: AssetRef
}
/** Complete mentions, in reading order. The longest label wins: “Ledgerly launch page” before “Ledgerly”. */
function findMentions({ text, refs }: Draft): Span[] {
  const byLength = [...refs].sort((a, b) => b.label.length - a.label.length)
  const out: Span[] = []
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    if (!startsMention(text, at)) continue
    const ref = byLength.find((r) => text.startsWith(r.label, at + 1) && !WORD.test(text[at + 1 + r.label.length] ?? ' '))
    if (ref) out.push({ start: at, end: at + 1 + ref.label.length, ref })
  }
  return out
}

/** The picked assets that the text still mentions, each once. */
export const activeRefs = (draft: Draft): AssetRef[] => [...new Set(findMentions(draft).map((m) => m.ref))]

export interface MentionQuery {
  /** Position of the @. */
  start: number
  /** End of the text a pick replaces. */
  end: number
  query: string
}
/** The unfinished mention at the caret. It may contain spaces, because labels do. */
export function findQuery(draft: Draft, caret: number): MentionQuery | null {
  const { text } = draft
  const before = text.slice(0, caret)
  let start = before.lastIndexOf('@')
  while (start > 0 && !startsMention(text, start)) start = before.slice(0, start).lastIndexOf('@')
  if (start < 0) return null
  const query = before.slice(start + 1)
  if (query.length > MAX_QUERY || /^\s|\n/.test(query)) return null
  const done = findMentions(draft).find((m) => m.start === start)
  if (done && caret >= done.end) return null
  return { start, end: done?.end ?? caret, query }
}

/** Also narrows results that belong to the previous keystroke, so Enter never picks a stale one. */
export const matching = (results: SearchResult[], query: string) => results.filter((r) => r.label.toLowerCase().includes(query.toLowerCase()))

/** What to type in place of the query, and the refs that go with it. */
export function pickMention(draft: Draft, at: MentionQuery, picked: AssetRef): { insert: string; refs: AssetRef[] } {
  const same = (r: AssetRef) => r.kind === picked.kind && r.id === picked.id
  const mentioned = activeRefs({ ...draft, text: draft.text.slice(0, at.start) + draft.text.slice(at.end) })
  // A client's response and project often share a name. The second one says which it is.
  const taken = mentioned.some((r) => !same(r) && r.label === picked.label)
  const label = mentioned.find(same)?.label ?? (taken ? `${picked.label} (${KIND_LABEL[picked.kind].toLowerCase()})` : picked.label)
  const next = draft.text[at.end]
  return {
    insert: `@${label}${next !== undefined && !WORD.test(next) ? '' : ' '}`,
    refs: [...draft.refs.filter((r) => r.label !== label && !same(r)), { kind: picked.kind, id: picked.id, label }],
  }
}
