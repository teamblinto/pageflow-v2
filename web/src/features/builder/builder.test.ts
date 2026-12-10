import { MAX, readTemplate, type PageContent, type ProjectRevision } from '@pageflow/shared'
import { describe, expect, it } from 'vitest'
import { applyEdits, checkEdits, collisions, describeEdits, hasEdits, mergeEdits, noEdits, withoutSaved } from './edits'
import { imageProblem } from '@/lib/images'
import { toHref } from './fields'
import { beforeRequest, groupRevisions } from './history'
import { colourName, colourNames, optionNames } from './styleNames'

const { manifest, sample } = readTemplate(`<html><head><title data-pf-text="meta.title">T</title></head><body>
  <section data-pf-section="hero"><h1 data-pf-text="hero.title" data-pf-max="10">Title</h1><p data-pf-text="hero.text">Text</p></section>
  <section data-pf-section="faq" data-pf-optional data-pf-label="Questions"><h2 data-pf-text="faq.title">FAQ</h2></section></body></html>`)
const edit = (patch: Parameters<typeof mergeEdits>[1]) => mergeEdits(noEdits, patch)

describe('edits', () => {
  it('lays edits over the saved page', () => {
    const next = applyEdits(sample, edit({ slots: { 'hero.title': 'New' }, hidden: { faq: true } }))
    expect(next.slots['hero.title']).toBe('New')
    expect(next.slots['hero.text']).toBe('Text')
    expect(next.hiddenSections).toEqual(['faq'])
    expect(applyEdits(next, edit({ hidden: { faq: false } })).hiddenSections).toEqual([])
  })
  it('keeps what was typed while saving', () => {
    const sent = edit({ slots: { 'hero.title': 'A', 'hero.text': 'B' } })
    const left = withoutSaved(mergeEdits(sent, { slots: { 'hero.text': 'B more' } }), sent)
    expect(left.slots).toEqual({ 'hero.text': 'B more' })
    expect(hasEdits(withoutSaved(sent, sent))).toBe(false)
  })
  it('holds back only the field that breaks a rule', () => {
    const { issues, valid } = checkEdits(manifest, sample, edit({ slots: { 'hero.title': 'Far too long for this', 'hero.text': 'Fine' } }))
    expect(issues.map((i) => i.path)).toEqual(['hero.title'])
    expect(valid.slots).toEqual({ 'hero.text': 'Fine' })
  })
  it('finds collisions only in fields both people changed', () => {
    const theirs: PageContent = { ...sample, slots: { ...sample.slots, 'hero.title': 'Theirs' } }
    expect(collisions(edit({ slots: { 'hero.text': 'Mine' } }), sample, theirs)).toEqual([])
    expect(collisions(edit({ slots: { 'hero.title': 'Mine' } }), sample, theirs)).toEqual(['hero.title'])
    expect(collisions(edit({ slots: { 'hero.title': 'Theirs' } }), sample, theirs)).toEqual([])
  })
  it('describes the change', () => {
    expect(describeEdits(manifest, edit({ slots: { 'hero.title': 'x', 'meta.title': 'y' } }))).toBe('Edited Hero, page details')
    expect(describeEdits(manifest, edit({ hidden: { faq: true } }))).toBe('Hid Questions')
  })
  it('keeps the description within what the server takes', () => {
    const sections = (count: number, label: (i: number) => string) => {
      const { manifest: many } = readTemplate(`<html><body>${Array.from({ length: count }, (_, i) => `<section data-pf-section="s${i}" data-pf-optional data-pf-label="${label(i)}"><p data-pf-text="s${i}.t">x</p></section>`).join('')}</body></html>`)
      return describeEdits(many, edit({ slots: Object.fromEntries(many.slots.map((s) => [s.key, 'new'])) }))
    }
    const text = sections(60, (i) => `Section number ${i}`)
    expect(text.length).toBeLessThanOrEqual(MAX.revisionSummary)
    expect(text.length).toBeGreaterThan(MAX.revisionSummary - 30)
    const [, names = '', more] = /^Edited (.*) and (\d+) more$/.exec(text) ?? []
    expect(names.split(', ').length + Number(more)).toBe(60)
    expect(sections(2, (i) => `${i}`.repeat(600))).toHaveLength(MAX.revisionSummary)
  })
})

describe('history', () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString()
  const rev = (n: number, summary: string, author: ProjectRevision['author'], kind: ProjectRevision['kind'], minute = n): ProjectRevision => ({ rev: n, kind, projectId: 'p', content: sample, templateVersionId: 'v', summary, author, createdAt: at(minute), published: false })
  const ai = (runId: string) => ({ type: 'ai' as const, runId, userId: 'u' })
  const me = { type: 'user' as const, userId: 'u' }
  const all = [
    rev(7, 'Restored “Hero”', me, 'restore'),
    rev(6, 'Edited Hero', me, 'edit'),
    rev(5, 'Hid Questions', me, 'edit'),
    rev(4, 'Make it shorter', ai('b'), 'request'),
    rev(3, 'Services', ai('a2'), 'build'),
    rev(2, 'Hero', ai('a'), 'build'),
    rev(1, 'Page details', ai('a'), 'build'),
  ]
  it('groups one request and one sitting', () => {
    expect(groupRevisions(all).map((g) => [g.title, g.steps.length])).toEqual([['Restored “Hero”', 1], ['Edited content', 2], ['Make it shorter', 1], ['First build', 3]])
  })
  it('undoes a whole request', () => {
    expect(beforeRequest(all, 4)).toBe(3)
    expect(beforeRequest(all, 3)).toBeNull()
  })
})

describe('images', () => {
  it('refuses what the server would refuse, before sending it', () => {
    expect(imageProblem({ size: 5 * 1024 * 1024, type: 'image/png' })).toBeNull()
    expect(imageProblem({ size: 5 * 1024 * 1024 + 1, type: 'image/png' })).toBe('Images can be up to 5 MB.')
    expect(imageProblem({ size: 10, type: 'image/svg+xml' })).toBe('Use a PNG, JPG, WebP, GIF or AVIF image.')
    expect(imageProblem({ size: 10, type: '' })).toBeNull()
  })
})

describe('link addresses', () => {
  it('completes what people type and refuses the rest', () => {
    expect(['example.com/a', 'hi@example.com', '+44 20 7946 0000', '#faq', ''].map(toHref)).toEqual(['https://example.com/a', 'mailto:hi@example.com', 'tel:+442079460000', '#faq', '#'])
    expect(['our website', 'https://', 'mailto:', 'javascript:alert(1)'].map(toHref)).toEqual([null, null, null, null])
  })
})

describe('style names', () => {
  it('names colours', () => {
    expect(['#1f5c4d', '#23477a', '#7a3b2e', '#ffffff', '#000'].map(colourName)).toEqual(['Dark green', 'Dark blue', 'Dark brown', 'White', 'Black'])
    expect(colourNames(['#23477a', '#1d3c6a'])).toEqual(['Dark blue', 'Dark blue 2'])
  })
  it('names sizes and fonts', () => {
    expect(optionNames(['0px', '10px', '24px'])).toEqual(['None', 'Small', 'Large'])
    expect(optionNames(['"Georgia", serif', 'sans-serif'])).toEqual(['Georgia', 'Sans serif'])
  })
})
