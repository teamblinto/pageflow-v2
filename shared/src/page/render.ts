import type { ListItemValue, PageContent, SlotValue, TemplateFiles } from '../types'
import { attr, cloneElement, elementsOf, find, isSafeImage, isSafeLink, parseDocument, sanitizeInline, setAttr, setChildren, setText, toFragment, toHtml, walk } from './dom'
import type { Element, ParentNode } from './dom'
import { isImage, isLink, isList } from './content'
import { SLOT_ATTRS, linkAttr, skeletonOf } from './template'

function fillScalar(el: Element, get: (key: string) => SlotValue | undefined): void {
  const text = attr(el, SLOT_ATTRS.text)
  if (text !== null) {
    const value = get(text)
    if (typeof value === 'string') setText(el, value)
  }
  const content = attr(el, SLOT_ATTRS.content)
  if (content !== null) {
    const value = get(content)
    if (typeof value === 'string') setAttr(el, 'content', value)
  }
  const rich = attr(el, SLOT_ATTRS.rich)
  if (rich !== null) {
    const value = get(rich)
    if (typeof value === 'string') setChildren(el, toFragment(sanitizeInline(value)).childNodes)
  }
  const image = attr(el, SLOT_ATTRS.image)
  if (image !== null) {
    const value = get(image)
    if (isImage(value) && isSafeImage(value.src)) {
      setAttr(el, 'src', value.src)
      setAttr(el, 'alt', value.alt)
    }
  }
  const link = attr(el, SLOT_ATTRS.link)
  if (link !== null) {
    const value = get(link)
    if (isLink(value) && isSafeLink(value.href)) setAttr(el, linkAttr(el), value.href)
  }
}

function fill(root: ParentNode, content: PageContent): void {
  walk(root, (el) => {
    const section = attr(el, 'data-pf-section')
    if (section && content.hiddenSections.includes(section) && el.parentNode) {
      setChildren(el.parentNode, el.parentNode.childNodes.filter((c) => c !== el))
      return false
    }
    const variable = attr(el, 'data-pf-var')
    if (variable) {
      setAttr(el, 'content', content.variables[variable] ?? attr(el, 'content') ?? '')
      return false
    }
    const list = attr(el, SLOT_ATTRS.list)
    if (list !== null) {
      const value = content.slots[list]
      const prototype = elementsOf(el)[0]
      if (isList(value) && prototype) {
        setChildren(
          el,
          value.map((item: ListItemValue) => {
            const copy = cloneElement(prototype)
            fillScalar(copy, (key) => item[key])
            walk(copy, (child) => fillScalar(child, (key) => item[key]))
            return copy
          }),
        )
      }
      return false
    }
    fillScalar(el, (key) => content.slots[key])
    return true
  })
}

/** Puts content in the locked template. The result still links styles.css and script.js. */
export function fillTemplate(files: TemplateFiles, content: PageContent): string {
  const doc = parseDocument(files['index.html'])
  fill(doc, content)
  return toHtml(doc)
}

/** Lists that allow no items leave nothing on the page to compare. */
export const emptyLists = (content: PageContent): string[] => Object.keys(content.slots).filter((key) => isList(content.slots[key]) && content.slots[key].length === 0)

/** True when the rendered page differs from its template only in slot values. */
export function conformsToTemplate(html: string, files: TemplateFiles, content: PageContent): boolean {
  return skeletonOf(html, { page: true }) === skeletonOf(files['index.html'], { hiddenSections: content.hiddenSections, emptyLists: emptyLists(content) })
}

/** Blocks every outside connection, also when the document is opened directly. */
const csp = (images: string) =>
  `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:${images ? ` ${images}` : ''}; font-src data:; base-uri 'none'; form-action 'none'`

const MEDIA = '/media/'
/** Uploaded images are stored as `/media/<file>`. Each page host serves them somewhere else. */
function moveMedia(doc: ParentNode, base: string): void {
  walk(doc, (el) => {
    const src = el.tagName === 'img' ? attr(el, 'src') : null
    if (src?.startsWith(MEDIA)) setAttr(el, 'src', base + src.slice(MEDIA.length))
  })
}
const VARIABLE_VALUE = /^[#\w\s.,%()/'"-]*$/
function variableStyle(content: PageContent): string {
  const variables = Object.entries(content.variables)
    .filter(([name, value]) => /^--[\w-]+$/.test(name) && VARIABLE_VALUE.test(value))
    .map(([name, value]) => `${name}:${value}`)
    .join(';')
  return variables && `<style>:root{${variables}}</style>`
}
const add = (parent: ParentNode, html: string, first = false) => {
  const nodes = toFragment(html).childNodes
  setChildren(parent, first ? [...nodes, ...parent.childNodes] : [...parent.childNodes, ...nodes])
}

/**
 * The page as visitors get it: the filled template, with its own CSS and JS as separate,
 * unchanged files under `base`, and uploaded images under `${base}media/`.
 */
export function renderPublished(files: TemplateFiles, content: PageContent, base: string): string {
  const doc = parseDocument(fillTemplate(files, content))
  walk(doc, (el) => {
    if (el.tagName === 'link' && attr(el, 'href') === 'styles.css') setAttr(el, 'href', `${base}styles.css`)
    else if (el.tagName === 'script' && attr(el, 'src') === 'script.js') setAttr(el, 'src', `${base}script.js`)
  })
  moveMedia(doc, `${base}media/`)
  const head = find(doc, 'head')
  const variables = variableStyle(content)
  if (head && variables) add(head, variables)
  return toHtml(doc)
}

/**
 * Preview-only helper, never part of the page. Reports scroll position, follows
 * in-page links and hands outside links to the host window. It scrolls by hand
 * because `scrollIntoView` would also move the app around the frame, and ignores
 * a header that stays on top.
 */
const BRIDGE = `(function(){
var send=function(m){parent.postMessage(Object.assign({source:'pageflow-preview'},m),'*')};
var smooth=function(){return matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'};
var go=function(el,center){var b=el.getBoundingClientRect(),bar=0,n=document.elementFromPoint(innerWidth/2,1);
for(;n&&n!==document.documentElement;n=n.parentElement)if(/sticky|fixed/.test(getComputedStyle(n).position)&&!n.contains(el)){bar=Math.max(0,n.getBoundingClientRect().bottom);break}
if(bar>innerHeight/2)bar=0;
var own=(parseFloat(getComputedStyle(el).scrollMarginTop)||0)+(parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop)||0);
var gap=center?bar+Math.max(0,(innerHeight-bar-b.height)/2):own||bar;
scrollTo({top:scrollY+b.top-gap,behavior:smooth()})};
var t;addEventListener('scroll',function(){clearTimeout(t);t=setTimeout(function(){send({type:'scroll',y:scrollY})},60)},{passive:true});
addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href]');if(!a)return;e.preventDefault();
var h=a.getAttribute('href');if(h.charAt(0)==='#'){var el=h.length>1&&document.getElementById(h.slice(1));
if(el)go(el);else scrollTo({top:0,behavior:smooth()})}else send({type:'link',href:h})},true);
addEventListener('message',function(e){if(e.source!==parent||!e.data)return;
if(e.data.type==='pf:scroll')scrollTo({top:e.data.y,behavior:'instant'});
if(e.data.type==='pf:reveal'){var s=document.querySelector('[data-pf-section="'+CSS.escape(e.data.section)+'"]');if(s)go(s,true)}});
addEventListener('load',function(){send({type:'ready'})});
})();`

/**
 * One self-contained document for a sandboxed frame. `media` is the full address that
 * replaces `/media/`; without it only images inside the content load.
 */
export function renderPage(files: TemplateFiles, content: PageContent, media = ''): string {
  const doc = parseDocument(fillTemplate(files, content))
  const head = find(doc, 'head')
  const body = find(doc, 'body')
  walk(doc, (el) => {
    if (el.tagName === 'link' && attr(el, 'href') === 'styles.css') {
      el.tagName = el.nodeName = 'style'
      el.attrs = []
      setText(el, files['styles.css'].replace(/<\/style/gi, '<\\/style'))
    } else if (el.tagName === 'script' && attr(el, 'src') === 'script.js') {
      // Inline scripts can't be deferred, so the code waits for the document itself.
      el.attrs = []
      setText(el, `addEventListener('DOMContentLoaded',function(){\n${files['script.js'].replace(/<\/script/gi, '<\\/script')}\n});`)
    }
  })
  if (media) moveMedia(doc, media)
  const variables = variableStyle(content)
  if (head) {
    add(head, `<meta http-equiv="Content-Security-Policy" content="${csp(media)}">`, true)
    if (variables) add(head, variables)
  }
  if (body) add(body, `<script>${BRIDGE}</script>`)
  return toHtml(doc)
}
