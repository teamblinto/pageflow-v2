// The first answer starts open. All questions are copies of one, so the HTML can't say which.
const first = document.querySelector('.faq details')
if (first) first.open = true

// Without an address the answers go nowhere, and the visitor has to know that.
const form = document.querySelector('.lead-form')
form.addEventListener('submit', (event) => {
  if (form.getAttribute('action').startsWith('https://')) return
  event.preventDefault()
  form.querySelector('.form-status').textContent = 'This form isn’t connected yet, so nothing was sent.'
})
