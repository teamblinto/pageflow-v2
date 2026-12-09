import type { SlotDef } from '@pageflow/shared'
import { describe, expect, it } from 'vitest'
import { describeLimit, groupContent } from './describe'
import { pickFiles, readFiles, relink } from './importFiles'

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

describe('links to imported files', () => {
  const names = { link: 'Style.css', script: 'app.js' }
  it('follow the files to their new names and leave the rest as written', () => {
    const page = (css: string, js: string) => `<!doctype html>\r\n<HTML>\r\n<link  rel=stylesheet ${css}>\r\n<p class='a' >Use style.css</p><script defer ${js}></script>`
    const done = page('href="styles.css"', 'src="script.js"')
    expect(relink(page('href=style.css', 'src="app.js"'), names)).toBe(done)
    expect(relink(page("HREF='./css/style.css?v=2'", 'src="/js/app.js#x"'), names)).toBe(done)
    expect(relink(done, names)).toBe(done)
  })
  it.each(['<link rel="stylesheet" href="https://cdn.example/style.css">', '<link rel="stylesheet" href="//cdn.example/style.css">', '<link rel="stylesheet" href="reset.css">', '<link href="a/style.css"><link href="b/style.css">', '<a href="style.css">x</a>'])('stay when they lead elsewhere: %s', (html) => {
    expect(relink(html, names)).toBe(html)
  })
  it('change only for files that were chosen', async () => {
    const file = (name: string, text: string) => ({ name, text: () => Promise.resolve(text) }) as File
    const html = '<link rel="stylesheet" href="site.css"><script src="site.js"></script>'
    const files = await readFiles({ 'index.html': file('a.html', html), 'styles.css': file('site.css', 'a{}') })
    expect(files).toEqual({ 'index.html': '<link rel="stylesheet" href="styles.css"><script src="site.js"></script>', 'styles.css': 'a{}', 'script.js': '' })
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
