import { expect, test } from '@playwright/test'

test('prompt → form response → template → review → build → refine → publish', async ({ page }) => {
  const problems: string[] = []
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
  page.on('pageerror', (e) => problems.push(e.message))
  const preview = page.frameLocator('iframe[data-shown="true"]')

  await test.step('sign in', async () => {
    await page.goto('/')
    await page.getByLabel('Email').fill('maya@fieldnote.example')
    await page.getByLabel('Password', { exact: true }).fill('pageflow')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  })

  await test.step('prompt', async () => {
    await page.getByRole('textbox', { name: 'Describe the page' }).fill('A landing page for a solar installer')
    await page.getByRole('button', { name: 'Start project' }).click()
    await expect(page).toHaveURL(/\/projects\/[^/]+\/setup/)
  })

  await test.step('form response', async () => {
    await page.getByRole('radio', { name: /Brightwell Solar/ }).check()
    await page.getByRole('button', { name: 'Continue' }).click()
  })

  await test.step('template', async () => {
    await page.getByRole('radio', { name: /Practice/ }).check()
    await page.getByRole('button', { name: 'Continue' }).click()
  })

  await test.step('review: everything is editable and survives a refresh', async () => {
    const button = page.getByRole('textbox', { name: /button/i }).first()
    await button.fill('Get my free quote')
    await button.blur()
    await expect(page.getByText(/^(All changes )?saved$/i).first()).toBeVisible()
    await page.reload()
    await expect(page.getByRole('textbox', { name: /button/i }).first()).toHaveValue('Get my free quote')
    await page.getByRole('button', { name: 'Build page' }).click()
  })

  await test.step('build', async () => {
    await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible()
    await expect(page.getByText(/The page is (ready|built)/)).toBeVisible({ timeout: 60_000 })
    await expect(preview.getByText('Brightwell Solar').first()).toBeVisible()
    await expect(preview.getByRole('link', { name: 'Get my free quote' }).first()).toBeVisible()
  })

  await test.step('refine', async () => {
    await page.getByRole('textbox', { name: 'Ask for a change' }).fill('Change the headline to “Lower bills from day one”')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(preview.getByRole('heading', { level: 1 })).toHaveText('Lower bills from day one')
    await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden()
  })

  await test.step('publish', async () => {
    await page.getByRole('button', { name: 'Publish', exact: true }).click()
    const panel = page.getByRole('dialog', { name: 'Publish' })
    await panel.getByRole('radio', { name: /Public/ }).check()
    const address = await panel.getByRole('textbox', { name: 'Address' }).inputValue()
    await panel.getByRole('button', { name: 'Publish', exact: true }).click()
    await expect(panel.getByText(`preview.example.com/${address}`)).toBeVisible()

    // The page itself, as a visitor sees it. The mock keeps its data in this browser, so sign out instead of using another.
    await page.evaluate(() => localStorage.removeItem('pf-mock-session'))
    await page.goto(`/p/${address}`)
    await expect(preview.getByRole('heading', { level: 1 })).toHaveText('Lower bills from day one')
    await expect(page).toHaveTitle(/Brightwell Solar/)
  })

  expect(problems).toEqual([])
})
