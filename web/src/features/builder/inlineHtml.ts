import { isSafeLink } from '@pageflow/shared'

const ALLOWED = new Set(['STRONG', 'EM', 'B', 'I', 'BR', 'A'])

/**
 * Copies only text, bold, italic, line breaks and safe links out of stored or
 * edited markup, so it can be shown inside the app. The renderer applies the same rule.
 */
export function cleanInline(html: string): DocumentFragment {
  const copy = (from: ParentNode, to: ParentNode): void => {
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) to.append(node.textContent ?? '')
      else if (node instanceof Element && node.tagName !== 'SCRIPT' && node.tagName !== 'STYLE') {
        const href = node.tagName === 'A' ? (node.getAttribute('href') ?? '') : null
        if (!ALLOWED.has(node.tagName) || (href !== null && !isSafeLink(href))) copy(node, to)
        else {
          const el = document.createElement(node.tagName)
          if (href !== null) el.setAttribute('href', href)
          copy(node, el)
          to.append(el)
        }
      }
    }
  }
  const out = document.createDocumentFragment()
  // A parsed document is inert: nothing in it loads or runs.
  copy(new DOMParser().parseFromString(html, 'text/html').body, out)
  return out
}

export function inlineHtml(html: string): string {
  const box = document.createElement('div')
  box.append(cleanInline(html))
  // Browsers leave one line break in an emptied editor.
  return box.textContent?.trim() ? box.innerHTML.replace(/&nbsp;/g, ' ') : ''
}
