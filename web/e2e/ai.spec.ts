import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const open = async (page: Page, path: string, plan = 'normal') => {
  await page.addInitScript((value) => {
    if (window !== window.top) return
    localStorage.setItem('pf-mock-session', 'u_maya')
    localStorage.setItem('pf-dev', JSON.stringify({ latency: 'instant', plan: value }))
  }, plan)
  await page.goto(path)
}
const noProblems = async (page: Page) => {
  // Entry motion would lower measured contrast.
  await page.waitForTimeout(350)
  const { violations } = await new AxeBuilder({ page }).exclude('iframe').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
}

test('the model picker works from the keyboard, remembers the choice and never sends the message', async ({ page }) => {
  await open(page, '/chat')
  await page.getByRole('textbox', { name: 'Message' }).fill('Not finished yet')
  const trigger = page.getByRole('button', { name: /^Model:/ })
  await trigger.click()
  const search = page.getByRole('combobox', { name: 'Search models' })
  await expect(search).toBeFocused()
  await noProblems(page)
  await search.fill('sonnet')
  await search.press('Enter')
  await expect(trigger).toHaveText(/Sonnet\s*Medium/)
  await page.getByRole('radio', { name: 'High' }).check({ force: true })
  await page.keyboard.press('Enter')
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(page).toHaveURL(/\/chat$/)
  await page.reload()
  await expect(trigger).toHaveText(/Sonnet\s*High/)
})

test('the picker fits a phone', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true })
  const page = await context.newPage()
  await open(page, '/projects/prj_harbour')
  await page.getByRole('button', { name: /^Model:/ }).click()
  await page.getByRole('button', { name: 'More models (1)' }).click()
  await expect(page.getByRole('switch', { name: 'Fast mode' })).toBeInViewport()
  const box = await page.getByRole('dialog', { name: 'Model' }).boundingBox()
  expect(box && box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 700).toBe(true)
  await noProblems(page)
  await context.close()
})

test('usage grows with a reply and warns before the limit', async ({ page }) => {
  await open(page, '/chat', 'low')
  const trigger = page.getByRole('button', { name: /^Usage/ })
  await expect(trigger).toContainText(/\d% of plan left/)
  await page.getByRole('textbox', { name: 'Message' }).fill('What’s waiting for someone right now?')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Reply finished')).toBeAttached()
  await trigger.click()
  const panel = page.getByRole('dialog', { name: 'Usage' })
  await expect(panel.getByRole('meter', { name: 'Context' })).toBeVisible()
  await expect(panel.getByRole('row', { name: /^Latest reply/ })).toBeVisible()
  await expect(panel.getByText('Almost used up')).toBeVisible()
  await expect(panel.getByText(/^Resets in/).first()).toBeVisible()
  await noProblems(page)
})

test('a used-up plan is explained where the message is written and in Settings', async ({ page }) => {
  await open(page, '/chat', 'limited')
  await expect(page.getByText(/The Claude plan limit is reached \(5 hours\)\. It resets at/).first()).toBeVisible()
  await page.goto('/settings/ai')
  await expect(page.getByText('Plan limit reached')).toBeVisible()
  await expect(page.getByText('Used up')).toBeVisible()
  await noProblems(page)
})
