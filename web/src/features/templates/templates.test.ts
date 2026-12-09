import type { SlotDef } from '@pageflow/shared'
import { describe, expect, it } from 'vitest'
import { describeLimit, groupContent } from './describe'
import { pickFiles } from './importFiles'

const file = (name: string, size = 10) => ({ name, size })
const slot = (key: string, extra: Partial<SlotDef> = {}): SlotDef => ({ key, type: 'text', label: key, section: null, required: true, maxLength: 60, ...extra })

describe('pickFiles', () => {
  it('sorts files by extension, whatever they are called', () => {
    expect(pickFiles([file('main.CSS'), file('landing.htm'), file('app.js')])).toMatchObject({
      ok: true,
      files: { 'index.html': { name: 'landing.htm' }, 'styles.css': { name: 'main.CSS' }, 'script.js': { name: 'app.js' } },
    })
  })
  it.each([
    [[file('a.css')], 'Include an HTML file.'],
    [[file('a.html'), file('b.html')], 'Choose only one HTML file'],
    [[file('a.html'), file('logo.png')], '“logo.png” isn’t'],
    [[file('a.html', 2_000_000)], 'larger than 1 MB'],
  ])('explains what is wrong', (files, message) => {
    const result = pickFiles(files)
    expect(result.ok ? '' : result.message).toContain(message)
  })
})

describe('editable content', () => {
  it('describes lists with their fields', () => {
    const fields = [slot('Name', { maxLength: 48 }), slot('Body', { maxLength: 180 })]
    expect(describeLimit(slot('items', { type: 'list', minItems: 3, maxItems: 6, fields }))).toBe('3 to 6 items, each with name (up to 48 characters) and body (up to 180 characters)')
  })
  it('keeps page order and drops empty sections', () => {
    const sections = [
      { key: 'hero', label: 'Hero', optional: false },
      { key: 'art', label: 'Art', optional: true },
    ]
    const groups = groupContent({ sections, slots: [slot('title'), slot('hero.title', { section: 'hero' })], variables: [] })
    expect(groups.map((g) => g.label)).toEqual(['Hero', 'Whole page'])
  })
})
