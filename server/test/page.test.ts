import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkPage, conformsToTemplate, fillTemplate, readTemplate, renderPublished, validateContent, validateTemplate, type TemplateFiles } from '@pageflow/shared'
import { describe, expect, it } from 'vitest'

/** The rules that keep a page inside its template. Found while building the server; each was once a way around them. */
const page = (body: string, o: { head?: string; css?: string } = {}): TemplateFiles => ({
  'index.html': `<!doctype html><html lang="en"><head><title data-pf-text="meta.title">Title</title>${o.head ?? ''}<link rel="stylesheet" href="styles.css"></head><body>${body}<script src="script.js"></script></body></html>`,
  'styles.css': o.css ?? '',
  'script.js': '',
})
const errors = (files: TemplateFiles) => validateTemplate(files).filter((i) => i.severity === 'error')

describe('slot markers can’t reach code', () => {
  it.each([
    ['a script', '<script data-pf-text="x">1</script>'],
    ['a style', '<style data-pf-text="x">a{}</style>'],
    ['a noscript', '<noscript data-pf-rich="x">a</noscript>'],
    ['a template', '<template data-pf-rich="x">a</template>'],
    ['a list item', '<ul data-pf-list="l"><li><script data-pf-text="x">1</script></li></ul>'],
    ['rich text in a textarea', '<textarea data-pf-rich="x">a</textarea>'],
    ['the content of something else', '<p data-pf-content="x" content="a">a</p>'],
  ])('%s', (_name, body) => expect(errors(page(body))).not.toEqual([]))
  it('a redirect', () => {
    expect(errors(page('', { head: '<meta http-equiv="refresh" data-pf-content="r" content="5">' }))).not.toEqual([])
    expect(errors(page('', { head: '<meta http-equiv="refresh" content="0;url=https://evil.test">' }))).not.toEqual([])
    expect(errors(page('', { head: '<meta name="description" data-pf-content="d" content="Fine">' }))).toEqual([])
  })
})

describe('templates are self-contained', () => {
  it.each([
    '<img alt="" src="photo.jpg">',
    '<img alt="" src="//cdn.test/a.png">',
    '<img alt="" src="data:image/png;base64,AA==" srcset="a.png 1x, https://x.test/b.png 2x">',
    '<img alt="" src="data:image/png;base64,AA==" srcset="data:image/png;base64,AA== 1x, https://x.test/b.png 2x">',
    '<video poster="p.jpg"></video>',
    '<p style="background:url(https://x.test/a.png)">a</p>',
    '<p style="background:url(a.png)">a</p>',
    '<style>@import "x.css";</style>',
    '<style>a{background:url(\'https://x.test\')}</style>',
    '<svg><use href="https://x.test/i.svg#a"></use></svg>',
    '<svg><image xlink:href="https://x.test/i.png"></image></svg>',
    '<a href="javascript:alert(1)">a</a>',
    '<a href=" java\nscript:alert(1)">a</a>',
    '<a href="/pricing">a</a>',
    '<a href="https://x.test" ping="https://spy.test">a</a>',
    '<base href="https://x.test">',
    '<script src="other.js"></script>',
    '<form action="http://x.test"></form>',
    '<form></form>',
    '<form action="https://x.test"><button formaction="https://y.test">a</button></form>',
  ])('refuses %s', (body) => expect(errors(page(body))).not.toEqual([]))

  it.each(['a{background:url(a.png)}', 'a{background:url(\n"https://x.test/a.png")}', '@\\69mport "a.css";', '@font-face{src:url(/fonts/a.woff2)}', 'a{background:image-set("a.png" 1x)}'])('refuses the CSS %s', (css) =>
    expect(errors(page('', { css }))).not.toEqual([]),
  )

  it('allows what a page can carry itself', () => {
    const svg = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E`
    const body = `<img alt="" src="${svg}"><svg><defs><g id="i"/></defs><use href="#i"></use></svg><p style="color:red">a</p><a href="#top">a</a><a href="mailto:a@b.test">a</a><form action="https://x.test"></form>`
    const css = `/* https://x.test url(a.png) */ a{background:url("${svg}");mask:url(#m)} b{background:url(data:image/png;base64,AA==)} c::before{content:'\\201C'}`
    expect(errors(page(body, { css }))).toEqual([])
  })
  it.each(['clinic', 'studio', 'launch'])('accepts the %s sample', (name) => {
    const file = (f: string) => readFileSync(join(import.meta.dirname, '../../shared/templates', name, f), 'utf8')
    expect(validateTemplate({ 'index.html': file('index.html'), 'styles.css': file('styles.css'), 'script.js': file('script.js') })).toEqual([])
  })
})

it('lets a page choose where its form goes', () => {
  const files = page('<form action="#" data-pf-link="contact.form"><input name="a"></form>')
  expect(errors(files)).toEqual([])
  const { manifest, sample } = readTemplate(files['index.html'])
  const content = { ...sample, slots: { ...sample.slots, 'contact.form': { href: 'https://forms.test/1' } } }
  expect(validateContent(manifest, content)).toEqual([])
  expect(renderPublished(files, content, '/x/')).toContain('action="https://forms.test/1"')
  expect(conformsToTemplate(fillTemplate(files, content), files, content)).toBe(true)
})

describe('lists', () => {
  const files = page('<section data-pf-section="a"><ul data-pf-list="a.items" data-pf-min="0"><li data-pf-text="name">One</li></ul></section>')
  const { manifest, sample } = readTemplate(files['index.html'])
  it('can be empty when the template allows it', () => {
    const content = { ...sample, slots: { 'meta.title': 'Mine', 'a.items': [] } }
    expect(validateContent(manifest, content)).toEqual([])
    expect(conformsToTemplate(fillTemplate(files, content), files, content)).toBe(true)
    expect(checkPage(manifest, sample, content)).toEqual([])
  })
  it('have no fields of their own invention', () => {
    expect(validateContent(manifest, { ...sample, slots: { ...sample.slots, 'a.items': [{ name: 'A', evil: 'x' }] } })).toMatchObject([{ path: 'a.items[0].evil' }])
  })
})

it('notices a headline or page title nobody replaced, but not a common heading or button', () => {
  const files = page('<section data-pf-section="hero"><h1 data-pf-text="hero.title">Say what you offer</h1><b data-pf-text="hero.cta.label">Get started</b></section><section data-pf-section="steps"><h2 data-pf-text="steps.title">How it works</h2></section>')
  const { manifest, sample } = readTemplate(files['index.html'])
  expect(checkPage(manifest, sample, sample).map((c) => c.slot)).toEqual(['meta.title', 'hero.title'])
})

it('reads deeply nested HTML quickly', () => {
  const start = performance.now()
  validateTemplate(page('<div>'.repeat(2000) + '</div>'.repeat(2000)))
  expect(performance.now() - start).toBeLessThan(1000)
})
