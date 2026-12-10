import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkPage, conformsToTemplate, fillTemplate, readTemplate, renderPublished, splitOptions, validateContent, validateTemplate, type TemplateFiles } from '@pageflow/shared'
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
    '<div><template shadowrootmode="open"><iframe src="https://x.test"></iframe></template></div>',
    '<form action="https://x.test"><button formaction="https://y.test">a</button></form>',
  ])('refuses %s', (body) => expect(errors(page(body))).not.toEqual([]))

  it.each(['a{background:url(a.png)}', 'a{background:url(\n"https://x.test/a.png")}', '@\\69mport "a.css";', '@font-face{src:url(/fonts/a.woff2)}', 'a{background:image-set("a.png" 1x)}',
    // Only looks like a comment.
    'a::before{content:"/*"} b{background:url(https://x.test/a.png)} c::before{content:"*/"}',
    'a{--x:\\2f\\2a;background:url(https://x.test/a.png);--y:\\2a\\2f}',
    'a{background:url(data:image/png,/*);mask:url(https://x.test/a.png);cursor:url(data:image/png,*/)}',
    'a{background:image-set(url("data:image/png;base64,AA==") 1x, "https://x.test/a.png" 2x)}',
  ])('refuses the CSS %s', (css) =>
    expect(errors(page('', { css }))).not.toEqual([]),
  )

  it('allows what a page can carry itself', () => {
    const svg = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E`
    const body = `<img alt="" src="${svg}"><svg><defs><g id="i"/></defs><use href="#i"></use></svg><p style="color:red">a</p><a href="#top">a</a><a href="mailto:a@b.test">a</a><form action="https://x.test"></form>`
    const css = `/* https://x.test url(a.png)\n   @import "x" */ d{background:image-set("data:image/png;base64,AA==" type("image/png") 1x)} a{background:url("${svg}");mask:url(#m)} b{background:url(data:image/png;base64,AA==)} c::before{content:'\\201C'}`
    expect(errors(page(body, { css }))).toEqual([])
  })
  it('accepts the sample that ships', () => {
    const file = (f: string) => readFileSync(join(import.meta.dirname, '../../shared/templates/leadgen', f), 'utf8')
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

it('wants a headline of its own also below an optional bar', () => {
  const { manifest, sample } = readTemplate(page('<p data-pf-section="bar" data-pf-optional data-pf-text="bar.text">News</p><section data-pf-section="hero"><h1 data-pf-text="hero.title">Headline</h1></section>')['index.html'])
  expect(checkPage(manifest, sample, { ...sample, hiddenSections: ['bar'] }).map((c) => c.slot)).toContain('hero.title')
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

describe('limits on what a small file can ask for', () => {
  const quickly = (work: () => unknown) => {
    const start = performance.now()
    work()
    expect(performance.now() - start).toBeLessThan(1500)
  }
  const bomb = (n: number) => `<p>${Array.from({ length: n }, (_, i) => `<b a${i}>`).join('')}</p>${'<p>x'.repeat(n)}`
  it('CSS that opens comments, strings or addresses without end', () => {
    for (const piece of ['/*', '"', "url('", 'url(', 'image-set("', '\\', '(', ' url( '])
      quickly(() => validateTemplate(page('', { css: piece.repeat(1_400_000 / piece.length) })))
  })
  it('style options', () => quickly(() => readTemplate(`<meta data-pf-var="--a" content="a" data-pf-options="${','.repeat(1_000_000)}">`)))
  it('tags that repeat in every paragraph', () => {
    quickly(() => expect(() => validateTemplate(page(bomb(3000)))).toThrow(RangeError))
    const { manifest, sample } = readTemplate(page('<p data-pf-rich="r" data-pf-max="20">a</p>')['index.html'])
    quickly(() => expect(validateContent(manifest, { ...sample, slots: { ...sample.slots, r: bomb(1500) } })).toMatchObject([{ path: 'r', message: 'R has too much formatting.' }]))
  })
})

it('splits style options outside brackets', () => expect(splitOptions(' rgb(0, 0, 0) | red,blue,, hsl(calc(1 + 2), 0%, 0%)')).toEqual(['rgb(0, 0, 0)', 'red', 'blue', 'hsl(calc(1 + 2), 0%, 0%)']))

describe('every part of a page is checked', () => {
  it('each list item, not only the first', () => {
    const files = page('<div data-pf-list="l"><a data-pf-link="to" href="#"><span data-pf-rich="t">One</span><b>Locked</b></a></div>')
    const { sample } = readTemplate(files['index.html'])
    const item = (t: string) => ({ to: { href: 'https://ok.test' }, t })
    const conforms = (...items: string[]) => {
      const content = { ...sample, slots: { ...sample.slots, l: items.map(item) } }
      return conformsToTemplate(fillTemplate(files, content), files, content)
    }
    expect(conforms('a', '<b>b</b>', 'c')).toBe(true)
    expect(conforms('x <a href="https://evil.test">y</a>', 'a')).toBe(false)
    expect(conforms('a', 'x <a href="https://evil.test">y</a>')).toBe(false)
  })
  it('a template whose sample items differ from each other', () => {
    const files = page('<ul data-pf-list="l"><li data-pf-text="t">One</li> <li class="wide" data-pf-text="t">Two</li></ul>')
    const { sample } = readTemplate(files['index.html'])
    expect(conformsToTemplate(fillTemplate(files, sample), files, sample)).toBe(true)
  })
  it('a name that is used in a hidden and in a visible section', () => {
    const files = page('<section data-pf-section="promo" data-pf-optional><h2 data-pf-text="name" data-pf-max="20">Acme</h2></section><section data-pf-section="hero" data-pf-optional><h1 data-pf-text="name">Acme</h1></section>')
    const { manifest, sample } = readTemplate(files['index.html'])
    const content = (hiddenSections: string[]) => ({ ...sample, slots: { ...sample.slots, name: 'A'.repeat(500) }, hiddenSections })
    expect(validateContent(manifest, content(['promo']))).toMatchObject([{ path: 'name' }])
    expect(checkPage(manifest, sample, content(['promo'])).map((c) => c.slot)).toContain('name')
    expect(validateContent(manifest, content(['promo', 'hero']))).toEqual([])
  })
  it('line breaks count, and empty tags aren’t text', () => {
    const { manifest, sample } = readTemplate(page('<p data-pf-rich="r" data-pf-max="20">a</p>')['index.html'])
    const issues = (r: string) => validateContent(manifest, { ...sample, slots: { ...sample.slots, r } })
    expect(issues(`a${'<br>'.repeat(19)}`)).toEqual([])
    expect(issues(`a${'<br>'.repeat(20)}`)).toMatchObject([{ path: 'r' }])
    expect(issues('<b> </b><br>')).toMatchObject([{ message: 'R is empty.' }])
  })
})

it.each([
  ['two sections with one name', '<section data-pf-section="a"></section><section data-pf-section="a"><p data-pf-text="x">a</p></section>'],
  ['two lists with one name', '<ul data-pf-list="a"><li data-pf-text="x">a</li></ul><ul data-pf-list="a"><li data-pf-text="x">a</li></ul>'],
  ['a list named like a text', '<p data-pf-text="a">a</p><ul data-pf-list="a"><li data-pf-text="x">a</li></ul>'],
  ['a text in a list that contains elements', '<ul data-pf-list="a"><li data-pf-text="x">a <b>b</b></li></ul>'],
  ['a field with two types', '<ul data-pf-list="a"><li><b data-pf-text="x">a</b><a href="#" data-pf-link="x">b</a></li></ul>'],
  ['a marker inside <template>', '<p data-pf-text="a">a</p><template><p data-pf-text="b">b</p></template>'],
])('refuses %s', (_name, body) => expect(errors(page(body))).not.toEqual([]))
