import { defaultTreeAdapter, parse, parseFragment, serialize, serializeOuter, type DefaultTreeAdapterTypes as T, type TreeAdapter } from 'parse5'

export type Node = T.Node
export type Element = T.Element
export type Document = T.Document
export type ParentNode = T.ParentNode

const MAX_ELEMENTS = 50_000
/** One piece of text has far fewer, and a page can have hundreds of them. */
const MAX_INLINE = 2000
/**
 * HTML repeats formatting tags that weren't closed in every block after them, so a small file
 * can describe billions of elements. Throws a RangeError, like nesting that is too deep.
 */
function limited(max: number): TreeAdapter<T.DefaultTreeAdapterMap> {
  let left = max
  return {
    ...defaultTreeAdapter,
    createElement: (tagName, namespace, attrs) => {
      if (left-- <= 0) throw new RangeError('This HTML has too many elements.')
      return defaultTreeAdapter.createElement(tagName, namespace, attrs)
    },
  }
}
export const parseDocument = (html: string): Document => parse(html, { sourceCodeLocationInfo: true, treeAdapter: limited(MAX_ELEMENTS) })
export const toFragment = (html: string) => parseFragment(html, { treeAdapter: limited(MAX_INLINE) })
export const toHtml = (node: ParentNode): string => serialize(node)
export const toOuterHtml = (el: Element): string => serializeOuter(el)

export const isElement = (node: Node): node is Element => 'tagName' in node
export const elementsOf = (node: ParentNode): Element[] => node.childNodes.filter(isElement)

export function attr(el: Element, name: string): string | null {
  return el.attrs.find((a) => a.name === name)?.value ?? null
}

export function setAttr(el: Element, name: string, value: string): void {
  const found = el.attrs.find((a) => a.name === name)
  if (found) found.value = value
  else el.attrs.push({ name, value })
}

export function textOf(node: Node): string {
  if (node.nodeName === '#text') return (node as T.TextNode).value
  if ('childNodes' in node) return node.childNodes.map(textOf).join('')
  return ''
}

export const cleanText = (value: string) => value.replace(/\s+/g, ' ').trim()

export function setText(el: Element, value: string): void {
  el.childNodes = value ? [{ nodeName: '#text', value, parentNode: el }] : []
}

export function setChildren(el: ParentNode, children: T.ChildNode[]): void {
  el.childNodes = children
  for (const child of children) child.parentNode = el
}

/** Copies a subtree. Source locations are dropped. */
export function cloneElement(el: Element): Element {
  const copy: Element = { ...el, attrs: el.attrs.map((a) => ({ ...a })), childNodes: [], sourceCodeLocation: null }
  setChildren(
    copy,
    el.childNodes.map((child) => (isElement(child) ? cloneElement(child) : { ...child })),
  )
  return copy
}

/** Depth-first walk. Return `false` from `visit` to skip an element's children. */
export function walk(node: ParentNode, visit: (el: Element) => boolean | void): void {
  for (const child of [...node.childNodes]) {
    if (!isElement(child)) continue
    if (visit(child) !== false) walk(child, visit)
  }
}

export function find(node: ParentNode, tagName: string): Element | null {
  let found: Element | null = null
  walk(node, (el) => {
    if (!found && el.tagName === tagName) found = el
    return !found
  })
  return found
}

export const isExternal = (url: string) => /^(https?:)?\/\//i.test(url.trim())
const SAFE_LINK = /^(https?:\/\/|mailto:|tel:|#)/i
/** True for the link schemes a page may use. */
export const isSafeLink = (href: string) => SAFE_LINK.test(href.trim())
const SAFE_IMAGE = /^(data:image\/(png|jpe?g|webp|gif|avif|svg\+xml)[;,]|\/media\/)/i
export const isSafeImage = (src: string) => SAFE_IMAGE.test(src.trim())

const INLINE_TAGS = new Set(['strong', 'em', 'b', 'i', 'br', 'a'])

/** Keeps strong, em, b, i, br and safe links. Everything else becomes plain text. */
export function sanitizeInline(html: string): string {
  const fragment = toFragment(html)
  const clean = (nodes: T.ChildNode[]): T.ChildNode[] =>
    nodes.flatMap((node): T.ChildNode[] => {
      if (node.nodeName === '#text') return [node]
      if (!isElement(node)) return []
      if (node.tagName === 'script' || node.tagName === 'style') return []
      const children = clean(node.childNodes)
      if (!INLINE_TAGS.has(node.tagName)) return children
      const href = node.tagName === 'a' ? attr(node, 'href') : null
      if (node.tagName === 'a' && !(href && isSafeLink(href))) return children
      node.attrs = href ? [{ name: 'href', value: href }] : []
      setChildren(node, children)
      return [node]
    })
  setChildren(fragment, clean(fragment.childNodes))
  return toHtml(fragment)
}
