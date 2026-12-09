/** What the page itself can tell. Screenshots and script errors come from Chromium. */
export interface Measured {
  overflow: number
  overflowSection: string | null
  brokenImages: { src: string; section: string | null }[]
  height: number
}

/**
 * Runs inside the page, in a world of its own: it shares the DOM with the template's script
 * but none of its variables, so that script can't change what is measured. It is sent as
 * text and can't use anything from outside.
 */
async function measurePage(settleMs: number): Promise<Measured> {
  const root = document.documentElement
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  const frame = () => Promise.race([new Promise<void>((resolve) => requestAnimationFrame(() => resolve())), wait(100)])
  const within = (work: Promise<unknown>) => Promise.race([work.catch(() => undefined), wait(settleMs)])
  const sectionOf = (el: Element) => el.closest('[data-pf-section]')?.getAttribute('data-pf-section')?.slice(0, 200) ?? null

  // Scrolls through once, as a visitor would, so parts that appear on scroll are in their final place.
  const images = [...document.images]
  for (const img of images) img.loading = 'eager'
  await within(document.fonts.ready)
  const steps = Math.min(40, Math.ceil(root.scrollHeight / innerHeight))
  for (let i = 1; i <= steps; i++) {
    scrollTo({ top: i * innerHeight, behavior: 'instant' })
    await frame()
  }
  scrollTo({ top: 0, left: 0, behavior: 'instant' })

  const broken: Measured['brokenImages'] = []
  await within(
    Promise.all(
      images.map(async (img) => {
        if (!img.hasAttribute('src') && !img.hasAttribute('srcset')) return
        // Rejects for every image that can't be shown, also for an SVG without a size of its own.
        await img.decode().catch(() => {
          if (img.isConnected && img.naturalWidth === 0) broken.push({ src: (img.getAttribute('src') ?? '').slice(0, 400), section: sectionOf(img) })
        })
      }),
    ),
  )
  for (const animation of document.getAnimations()) {
    try {
      animation.finish()
    } catch {
      // Endless ones have no last frame.
    }
  }
  await frame()
  await frame()

  // What applies to the window comes from <html>, or from <body> when <html> doesn't say.
  const own = getComputedStyle(root).overflowX
  const windowOverflow = own === 'visible' && document.body ? getComputedStyle(document.body).overflowX : own
  const scrolls = windowOverflow !== 'hidden' && windowOverflow !== 'clip'
  const width = root.clientWidth
  const overflow = scrolls ? Math.max(0, root.scrollWidth - width) : 0

  /** True when an ancestor hides or scrolls the part that sticks out, or when the element doesn't move the page at all. */
  const contained = (el: Element): boolean => {
    let { position } = getComputedStyle(el)
    for (let up = el.parentElement; up && up !== root && up !== document.body; up = up.parentElement) {
      if (position === 'fixed') return true
      const style = getComputedStyle(up)
      const holds = style.position !== 'static' || style.transform !== 'none'
      if (position === 'absolute' && !holds) continue
      if (style.overflowX !== 'visible') return true
      position = style.position
    }
    return position === 'fixed'
  }
  let overflowSection: string | null = null
  if (overflow > 0) {
    const rtl = getComputedStyle(root).direction === 'rtl'
    let furthest = 1
    for (const el of [...document.querySelectorAll('[data-pf-section], [data-pf-section] *')].slice(0, 20_000)) {
      const box = el.getBoundingClientRect()
      if (box.width === 0 && box.height === 0) continue
      // Long words stick out of a box that itself fits.
      const spill = getComputedStyle(el).overflowX === 'visible' ? Math.max(0, el.scrollWidth - el.clientWidth) : 0
      const past = (rtl ? -box.left : box.right - width) + spill
      if (past > furthest && !contained(el)) {
        furthest = past
        overflowSection = sectionOf(el)
      }
    }
  }
  return { overflow, overflowSection, brokenImages: broken.slice(0, 50), height: Math.max(root.scrollHeight, 0) }
}

/** `__name` is a helper that esbuild may have put in the function's text. */
export const measureExpression = (settleMs: number): string => `{ const __name = (f) => f; (${measurePage.toString()})(${settleMs}) }`
