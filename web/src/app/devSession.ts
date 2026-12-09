export function signInAs(userId: string, next = '/') {
  localStorage.setItem('pf-mock-session', userId)
  location.assign(next)
}
