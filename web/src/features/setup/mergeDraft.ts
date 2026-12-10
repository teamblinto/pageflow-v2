import type { BriefAnswer, Id, ProjectBrief, ProjectDraftPatch } from '@pageflow/shared'
import { same } from '@/lib/same'

/** What the answers being edited looked like before the first edit. */
export interface AnswersBase {
  submissionId: Id | null
  answers: BriefAnswer[]
}

/**
 * Somebody else saved this draft first. Unsaved changes go on top of theirs. Answers are one list,
 * so they are compared one by one: what only they changed stays theirs.
 */
export function mergeDraft(mine: ProjectDraftPatch, base: AnswersBase | null, theirs: ProjectBrief): ProjectDraftPatch {
  if (!mine.answers || !base) return mine
  // They chose another client. These edits only make sense with the answers they were made in.
  if (theirs.submissionId !== base.submissionId) return { submissionId: base.submissionId, ...mine }
  const mineById = new Map(mine.answers.map((a) => [a.id, a]))
  const baseById = new Map(base.answers.map((a) => [a.id, a]))
  const theirIds = new Set(theirs.answers.map((a) => a.id))
  const changed = (a: BriefAnswer) => !same(a, baseById.get(a.id))
  const kept = theirs.answers
    // Gone from my list means that I removed it, unless they added it.
    .filter((a) => mineById.has(a.id) || !baseById.has(a.id))
    .map((a) => {
      const own = mineById.get(a.id)
      return own && changed(own) ? own : a
    })
  return { ...mine, answers: [...kept, ...mine.answers.filter((a) => !theirIds.has(a.id) && changed(a))] }
}
