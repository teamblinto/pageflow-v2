/** Links inside a page open outside it. The page's own frame can't navigate. */
export function openLink(href: string): void {
  if (/^https?:/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer')
  else if (/^(mailto|tel):/i.test(href)) location.assign(href)
}
