// The header steps aside while reading down, so pictures get the whole screen,
// and returns as soon as someone scrolls up. CSS keeps it visible while it has focus.
const header = document.querySelector('.top')
let last = window.scrollY
window.addEventListener(
  'scroll',
  () => {
    const y = window.scrollY
    if (Math.abs(y - last) < 8) return
    header.classList.toggle('away', y > last && y > 240)
    last = y
  },
  { passive: true },
)
