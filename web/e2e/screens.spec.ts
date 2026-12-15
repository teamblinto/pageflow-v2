import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

/** Every screen at every size and theme: no console errors, no sideways scroll, no WCAG A/AA violations. */
interface Screen {
  name: string
  path: string
  /** Text or heading that proves the content arrived. */
  ready: (page: Page) => ReturnType<Page['locator']>
  signedOut?: boolean
  open?: (page: Page) => Promise<void>
}
const heading = (name: string | RegExp) => (page: Page) => page.getByRole('heading', { name }).first()
const frame = (page: Page) => page.locator('iframe[data-shown="true"]').first()

const screens: Screen[] = [
  { name: 'sign-in', path: '/sign-in', signedOut: true, ready: heading(/sign in/i) },
  { name: 'sign-in-problem', path: '/sign-in?error=google_unknown', signedOut: true, ready: (p) => p.getByText('No member uses this Google account') },
  { name: 'owner-setup', path: '/setup/owner-setup', signedOut: true, ready: (p) => p.getByLabel('Workspace name') },
  { name: 'owner-setup-expired', path: '/setup/used', signedOut: true, ready: heading('This setup link no longer works') },
  { name: 'forgot-password', path: '/forgot-password', signedOut: true, ready: heading(/password/i) },
  { name: 'reset-password', path: '/reset-password/reset-maya', signedOut: true, ready: (p) => p.getByLabel(/password/i).first() },
  { name: 'invite', path: '/invite/welcome-sofia', signedOut: true, ready: (p) => p.getByLabel(/name/i).first() },
  { name: 'invite-expired', path: '/invite/expired-invite', signedOut: true, ready: heading(/./) },
  { name: 'public-form', path: '/f/landing-brief-7k2m', signedOut: true, ready: (p) => p.getByRole('textbox').first() },
  { name: 'public-form-closed', path: '/f/brand-2025-z1hc', signedOut: true, ready: heading(/./) },
  { name: 'dashboard', path: '/', ready: (p) => p.getByText('Harbour & Oak').first() },
  { name: 'setup-brief', path: '/projects/prj_wren/setup', ready: (p) => p.getByRole('radio', { name: /Brightwell/ }), open: async (p) => p.getByRole('button', { name: /^(Back|Brief)/ }).first().click() },
  { name: 'setup-template', path: '/projects/prj_wren/setup', ready: (p) => p.getByRole('radio', { name: /Lead generation/ }) },
  { name: 'setup-review', path: '/projects/prj_wren/setup', ready: (p) => p.getByRole('button', { name: 'Build page' }), open: async (p) => { await p.getByRole('radio', { name: /Lead generation/ }).check(); await p.getByRole('button', { name: 'Continue' }).click() } },
  { name: 'builder', path: '/projects/prj_harbour', ready: (p) => p.getByRole('textbox', { name: 'Ask for a change' }) },
  { name: 'builder-page', path: '/projects/prj_harbour', ready: frame, open: async (p) => { const page = p.getByRole('radio', { name: 'Page', exact: true }); await p.getByRole('textbox', { name: 'Ask for a change' }).waitFor(); if (await page.count()) await page.check() } },
  { name: 'builder-content', path: '/projects/prj_harbour', ready: (p) => p.getByRole('textbox', { name: 'Title' }).first(), open: async (p) => p.getByRole('radio', { name: 'Content' }).check() },
  { name: 'builder-history', path: '/projects/prj_harbour', ready: heading('History'), open: async (p) => {
    await p.getByRole('textbox', { name: 'Ask for a change' }).waitFor()
    const more = p.getByRole('button', { name: 'History' })
    if (await more.count()) return more.click()
    await p.getByRole('button', { name: 'More' }).click()
    await p.getByRole('menuitem', { name: 'History' }).click()
  } },
  { name: 'builder-publish', path: '/projects/prj_harbour', ready: (p) => p.getByRole('dialog', { name: 'Publish' }), open: async (p) => p.getByRole('button', { name: /^Publish/ }).first().click() },
  { name: 'builder-attention', path: '/projects/prj_plainday', ready: (p) => p.getByText(/to fix before publishing/) },
  { name: 'forms', path: '/forms', ready: heading('Forms') },
  { name: 'form-editor', path: '/forms/form_brief', ready: (p) => p.getByRole('textbox').first() },
  { name: 'form-responses', path: '/forms/form_brief/responses', ready: (p) => p.getByText('Brightwell Solar').first() },
  { name: 'response', path: '/responses/sub_brightwell', ready: heading(/Brightwell/) },
  { name: 'templates', path: '/templates', ready: (p) => p.getByText('Lead generation').first() },
  { name: 'template', path: '/templates/tpl_leadgen', ready: frame },
  { name: 'template-editor', path: '/templates/tpl_leadgen/edit', ready: (p) => p.getByRole('textbox', { name: 'HTML code' }) },
  { name: 'chat-new', path: '/chat', ready: (p) => p.getByRole('textbox').first() },
  { name: 'settings-profile', path: '/settings/profile', ready: (p) => p.getByLabel('Name').first() },
  { name: 'settings-connections', path: '/settings/connections', ready: (p) => p.getByRole('button', { name: 'Connect Figma' }) },
  { name: 'settings-members', path: '/settings/members', ready: (p) => p.getByText('Priya').first() },
  { name: 'settings-ai', path: '/settings/ai', ready: (p) => p.getByText('Codex').first() },
  { name: 'settings-workspace', path: '/settings/workspace', ready: (p) => p.getByLabel(/name/i).first() },
  { name: 'settings-roadmap', path: '/settings/roadmap', ready: (p) => p.getByText('Approve the new design'), open: async (p) => p.getByRole('button', { name: 'App redesign', exact: true }).click() },
  { name: 'settings-roadmap-board', path: '/settings/roadmap?view=board', ready: heading('In review') },
  { name: 'settings-roadmap-item', path: '/settings/roadmap', ready: (p) => p.getByRole('dialog', { name: 'Edit item' }), open: async (p) => { await p.getByRole('button', { name: 'Options for Role management' }).click(); await p.getByRole('menuitem', { name: 'Edit' }).click() } },
  { name: 'command-menu', path: '/', ready: (p) => p.getByRole('option', { name: /Harbour/ }), open: async (p) => { await p.getByText('Harbour & Oak').first().waitFor(); await p.keyboard.press('Control+k') } },
  { name: 'not-found', path: '/nothing/here', ready: heading(/nothing/i) },
]

for (const screen of screens)
  test(screen.name, async ({ browser }) => {
    for (const width of [390, 768, 1440])
      for (const colorScheme of ['light', 'dark'] as const)
        await test.step(`${width} ${colorScheme}`, async () => {
          const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme, hasTouch: width === 390 })
          await context.addInitScript((signedOut) => {
            // Sandboxed pages have no storage.
            if (window !== window.top) return
            localStorage.setItem('pf-dev', '{"latency":"instant"}')
            if (!signedOut) localStorage.setItem('pf-mock-session', 'u_maya')
          }, screen.signedOut)
          const page = await context.newPage()
          const problems: string[] = []
          page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
          page.on('pageerror', (e) => problems.push(e.message))
          await page.goto(screen.path)
          await screen.open?.(page)
          await expect(screen.ready(page)).toBeVisible()
          // Entry motion would lower measured contrast.
          await page.waitForTimeout(350)
          const shots = process.env['SHOTS']
          if (shots) {
            await page.waitForTimeout(900)
            await page.screenshot({ path: `${shots}/${screen.name}-${width}-${colorScheme}.png` })
          }
          expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 'sideways scroll').toBeLessThanOrEqual(0)
          const axe = await new AxeBuilder({ page }).exclude('iframe').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
          expect.soft(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
          expect.soft(problems).toEqual([])
          await context.close()
        })
  })
