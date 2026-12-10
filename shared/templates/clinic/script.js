// Adds a hairline under the header once the page has moved.
const header = document.querySelector('.top')
const update = () => header.classList.toggle('scrolled', window.scrollY > 8)
window.addEventListener('scroll', update, { passive: true })
update()

// Opening one question closes the others.
const questions = document.querySelectorAll('.faq details')
questions.forEach((item) =>
  item.addEventListener('toggle', () => {
    if (item.open) questions.forEach((other) => { if (other !== item) other.open = false })
  }),
)
