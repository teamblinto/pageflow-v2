// The header button repeats the main one, so it only appears once that has
// scrolled away. Without this script it is simply always there.
const header = document.querySelector('.top')
const main = document.querySelector('.hero .button')
if (header && main && 'IntersectionObserver' in window) {
  new IntersectionObserver(([entry]) => header.classList.toggle('quiet', entry.isIntersecting || entry.boundingClientRect.top > 0), {
    rootMargin: '-72px 0px 0px',
  }).observe(main)
}
