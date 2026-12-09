import type { AssetRef } from '@pageflow/shared'
import { describe, expect, it } from 'vitest'
import { activeRefs, findQuery, matching, pickMention, type Draft } from './mentions'

const oak: AssetRef = { kind: 'project', id: 'p1', label: 'Harbour & Oak' }
const oakResponse: AssetRef = { kind: 'submission', id: 's1', label: 'Harbour & Oak' }
const ledgerly: AssetRef = { kind: 'submission', id: 's2', label: 'Ledgerly' }
const launch: AssetRef = { kind: 'project', id: 'p2', label: 'Ledgerly launch page' }

/** `|` marks the caret. */
const at = (marked: string, refs: AssetRef[] = []) => findQuery({ text: marked.replace('|', ''), refs }, marked.indexOf('|'))
const pick = (marked: string, ref: AssetRef, refs: AssetRef[] = []): Draft => {
  const draft = { text: marked.replace('|', ''), refs }
  const query = at(marked, refs)
  if (!query) throw new Error('No query at the caret')
  const picked = pickMention(draft, query, ref)
  return { text: draft.text.slice(0, query.start) + picked.insert + draft.text.slice(query.end), refs: picked.refs }
}

describe('findQuery', () => {
  it('opens at the start, after a space, a line break or a bracket', () => {
    expect(at('@|')?.query).toBe('')
    expect(at('Publish @har|')).toEqual({ start: 8, end: 12, query: 'har' })
    expect(at('One\n@h|')?.query).toBe('h')
    expect(at('(@h|')?.query).toBe('h')
  })
  it('keeps going through spaces', () => {
    expect(at('Open @Harbour & O|')?.query).toBe('Harbour & O')
  })
  it.each(['maya@field|', 'maya.l@|', 'a/@b|', 'wörd@x|', 'no mention|', '|@later', '@ |', '@one\ntwo|', '|', `@${'x'.repeat(61)}|`])('stays closed for %j', (text) => {
    expect(at(text)).toBeNull()
  })
  it('stays closed after a finished mention, and reopens inside one', () => {
    expect(at('@Harbour & Oak|', [oak])).toBeNull()
    expect(at('@Harbour & Oak please|', [oak])).toBeNull()
    expect(at('@Harbour & Oak mail a@b|', [oak])).toBeNull()
    expect(at('@Harb|our & Oak', [oak])).toEqual({ start: 0, end: 14, query: 'Harb' })
  })
})

describe('activeRefs', () => {
  it('drops a ref when its text is edited and brings it back on undo', () => {
    expect(activeRefs({ text: 'Open @Harbour & Oa', refs: [oak] })).toEqual([])
    expect(activeRefs({ text: 'Open @Harbour & Oak', refs: [oak] })).toEqual([oak])
  })
  it('needs whole labels and ignores email addresses', () => {
    expect(activeRefs({ text: '@Ledgerlyish me@Ledgerly', refs: [ledgerly] })).toEqual([])
    expect(activeRefs({ text: 'Is @Ledgerly, or (@Ledgerly) done?', refs: [ledgerly] })).toEqual([ledgerly])
  })
  it('prefers the longest label and follows reading order', () => {
    expect(activeRefs({ text: '@Ledgerly launch page', refs: [ledgerly, launch] })).toEqual([launch])
    expect(activeRefs({ text: '@Ledgerly launch page from @Ledgerly', refs: [ledgerly, launch] })).toEqual([launch, ledgerly])
  })
})

describe('pickMention', () => {
  it('replaces the query and adds a space only when needed', () => {
    expect(pick('Publish @har|', oak)).toEqual({ text: 'Publish @Harbour & Oak ', refs: [oak] })
    expect(pick('Publish @har|, please', oak).text).toBe('Publish @Harbour & Oak, please')
  })
  it('tells two assets with one name apart', () => {
    const draft = pick('@Harbour & Oak and @h|', oakResponse, [oak])
    expect(draft.text).toBe('@Harbour & Oak and @Harbour & Oak (response) ')
    expect(activeRefs(draft).map((r) => r.id)).toEqual(['p1', 's1'])
  })
  it('reuses the name once the other one is gone', () => {
    expect(pick('@h|', oakResponse, [oak])).toEqual({ text: '@Harbour & Oak ', refs: [oakResponse] })
  })
  it('lists an asset once when it is mentioned twice', () => {
    expect(activeRefs(pick('@Harbour & Oak and @h|', oak, [oak]))).toEqual([oak])
  })
})

it('narrows results without dropping typed spaces', () => {
  const results = [ledgerly, launch].map((r) => ({ ...r, hint: '' }))
  expect(matching(results, 'LEDGERLY').length).toBe(2)
  expect(matching(results, 'ledgerly ').map((r) => r.id)).toEqual(['p2'])
})
