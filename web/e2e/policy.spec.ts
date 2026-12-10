import { expect, test, type Page } from '@playwright/test'

/** The app runs under the server's own Content Security Policy. A blocked font, style or script shows up here. */
interface Site {
  origin: string
}
const { appCsp } = (await import(new URL('../../server/src/http/security.ts', import.meta.url).href)) as { appCsp: (config: { app: Site; private: Site }) => string }

const screens: [path: string, ready: (page: Page) => ReturnType<Page['locator']>][] = [
  ['/', (p) => p.getByText('Harbour & Oak').first()],
  ['/templates/tpl_leadgen/edit', (p) => p.getByRole('textbox', { name: 'HTML code' })],
  ['/projects/prj_harbour', (p) => p.getByRole('textbox', { name: 'Ask for a change' })],
  ['/forms/form_brief', (p) => p.getByRole('textbox').first()],
  ['/f/landing-brief-7k2m', (p) => p.getByRole('textbox').first()],
]
for (const [path, ready] of screens)
  test(`nothing is blocked on ${path}`, async ({ page, baseURL }) => {
    // The mock's previews are object URLs. The server's come from the private page host.
    const policy = appCsp({ app: { origin: baseURL ?? '' }, private: { origin: 'blob:' } })
    expect(policy).toContain("script-src 'self';")
    await page.route('**/*', async (route) => {
      if (route.request().resourceType() !== 'document' || route.request().frame() !== page.mainFrame()) return route.continue()
      const response = await route.fetch()
      return route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } })
    })
    await page.addInitScript(() => {
      if (window !== window.top) return
      localStorage.setItem('pf-mock-session', 'u_maya')
      localStorage.setItem('pf-theme', 'dark')
      const blocked: string[] = []
      Object.assign(window, { blocked })
      document.addEventListener('securitypolicyviolation', (e) => blocked.push(`${e.violatedDirective}: ${e.blockedURI}`))
    })
    await page.goto(path)
    await expect(ready(page)).toBeVisible()
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => (window as unknown as { blocked: string[] }).blocked)).toEqual([])
    expect(await page.evaluate(() => [document.documentElement.dataset['theme'], document.fonts.check('16px "Instrument Sans Variable"')])).toEqual(['dark', true])
  })
