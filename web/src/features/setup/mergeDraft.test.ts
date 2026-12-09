import type { BriefAnswer, ProjectBrief } from '@pageflow/shared'
import { describe, expect, it } from 'vitest'
import { mergeDraft } from './mergeDraft'

const list = (values: Record<string, string>): BriefAnswer[] => Object.entries(values).map(([id, value]) => ({ id, label: id, value }))
const brief = (answers: BriefAnswer[], submissionId: string | null = 's1'): ProjectBrief => ({ prompt: 'Theirs', formId: 'f', submissionId, answers })
const values = (answers: BriefAnswer[] | undefined) => Object.fromEntries((answers ?? []).map((a) => [a.id, a.value]))

describe('mergeDraft', () => {
  const base = { submissionId: 's1', answers: list({ a: '1', b: '2', c: '3' }) }
  it('keeps both people’s edits to different answers', () => {
    const merged = mergeDraft({ answers: list({ a: 'mine', b: '2', c: '3' }) }, base, brief(list({ a: '1', b: 'theirs', c: '3' })))
    expect(values(merged.answers)).toEqual({ a: 'mine', b: 'theirs', c: '3' })
  })
  it('keeps what I typed where both changed the same answer', () => {
    expect(values(mergeDraft({ answers: list({ a: 'mine', b: '2', c: '3' }) }, base, brief(list({ a: 'theirs', b: '2', c: '3' }))).answers)['a']).toBe('mine')
  })
  it('keeps additions and removals from both', () => {
    const merged = mergeDraft({ answers: list({ a: '1', b: '2', mine: 'x' }) }, base, brief(list({ b: '2', c: '3', theirs: 'y' })))
    expect(values(merged.answers)).toEqual({ b: '2', theirs: 'y', mine: 'x' })
  })
  it('brings back an answer they removed while I was editing it', () => {
    expect(values(mergeDraft({ answers: list({ a: 'mine', b: '2', c: '3' }) }, base, brief(list({ b: '2', c: '3' }))).answers)).toEqual({ a: 'mine', b: '2', c: '3' })
  })
  it('never puts my edits into another client’s answers', () => {
    const mine = { answers: list({ a: 'mine' }) }
    expect(mergeDraft(mine, base, brief(list({ a: 'Other client' }), 's2'))).toEqual({ submissionId: 's1', ...mine })
  })
  it('leaves other fields alone', () => {
    expect(mergeDraft({ prompt: 'Mine' }, null, brief([]))).toEqual({ prompt: 'Mine' })
  })
})
