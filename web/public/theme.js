/* global document, localStorage */
// Runs before first paint, so a chosen theme never flashes. A file, because the app's policy allows no inline scripts.
try {
  const theme = localStorage.getItem('pf-theme')
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme
} catch {
  // Storage can be switched off.
}
