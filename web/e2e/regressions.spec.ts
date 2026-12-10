import { expect, test, type Page } from '@playwright/test'

/** Faults found in review. Each test walks the path that used to go wrong. */
const open = async (page: Page, path: string, user = 'u_maya') => {
  await page.addInitScript((id) => {
    if (!sessionStorage.getItem('started')) localStorage.setItem('pf-mock-session', id)
    sessionStorage.setItem('started', '1')
  }, user)
  await page.goto(path)
}
const preview = (page: Page) => page.frameLocator('iframe[data-shown="true"]')
const content = async (page: Page, path: string) => {
  await open(page, path)
  await page.getByRole('radio', { name: 'Content' }).check({ force: true })
}
const allSaved = (page: Page) => expect(page.getByText('All changes saved')).toBeVisible()

test('adding a link keeps the selected words and explains a bad address', async ({ page }) => {
  await content(page, '/projects/prj_harbour')
  await page.locator('summary').evaluateAll((all) => all.forEach((s) => ((s.parentElement as HTMLDetailsElement).open = true)))
  const text = page.locator('[role="textbox"][contenteditable="true"]').first()
  await text.click()
  const before = await text.innerText()
  await page.keyboard.press('ControlOrMeta+A')
  await page.getByRole('button', { name: 'Link', exact: true }).first().click()
  const address = page.getByLabel('Link address')
  await address.fill('our website')
  await address.press('Enter')
  await expect(page.getByText('Enter a web address, an email or a phone number.')).toBeVisible()
  await address.fill('example.com')
  await address.press('Enter')
  await expect(text.locator('a[href="https://example.com"]')).toHaveCount(1)
  expect((await text.innerText()).trim()).toBe(before.trim())
  await page.getByRole('button', { name: 'Link', exact: true }).first().click()
  await address.press('Escape')
  await expect(text).toBeFocused()
})

test('undo puts back one item and keeps later edits; the top bar stays', async ({ page }) => {
  await content(page, '/projects/prj_harbour')
  await page.locator('summary').evaluateAll((all) => all.forEach((s) => ((s.parentElement as HTMLDetailsElement).open = true)))
  // By position: a list at its minimum can't lose another item, so it would no longer match.
  const lists = page.locator('fieldset', { has: page.locator(':scope > ol') })
  const list = lists.nth(await lists.evaluateAll((all) => all.findLastIndex((l) => l.querySelector('button[aria-label^="Remove"]:enabled'))))
  const items = list.locator('ol > li')
  const count = await items.count()
  const field = (n: number) => items.nth(n).locator('input:not([type="file"]), textarea').first()
  const removed = await field(1).inputValue()
  await list.getByRole('button', { name: /^Remove/ }).nth(1).click()
  await expect(items).toHaveCount(count - 1)
  await field(0).fill('Typed later')
  await page.getByRole('button', { name: 'Undo' }).last().click()
  await expect(items).toHaveCount(count)
  await expect(field(0)).toHaveValue('Typed later')
  await expect(field(1)).toHaveValue(removed)
  await allSaved(page)
  expect(await page.evaluate(() => [scrollY, document.documentElement.scrollHeight <= innerHeight])).toEqual([0, true])
})

test('the template editor reopens with the text that was just saved', async ({ page }) => {
  await open(page, '/templates/tpl_leadgen')
  const edit = page.getByRole('link', { name: /edit/i }).first()
  for (const word of ['alpha', 'beta']) {
    await edit.click()
    const code = page.getByRole('textbox', { name: 'HTML code' })
    await code.click()
    await page.keyboard.press('ControlOrMeta+Home')
    await page.keyboard.type(`<!-- ${word} -->`)
    await page.getByRole('link', { name: /^Back to/ }).click()
    await expect(page).toHaveURL(/tpl_leadgen$/)
  }
  await edit.click()
  await expect(page.getByRole('textbox', { name: 'HTML code' })).toContainText('<!-- beta --><!-- alpha -->')
})

test('two people editing one template choose which version stays', async ({ page, context }) => {
  await open(page, '/templates/tpl_leadgen/edit')
  const other = await context.newPage()
  await other.goto('/templates/tpl_leadgen/edit')
  const type = async (p: Page, word: string) => {
    await p.getByRole('textbox', { name: 'HTML code' }).click()
    await p.keyboard.press('ControlOrMeta+Home')
    await p.keyboard.type(`<!-- ${word} -->`)
  }
  await Promise.all([type(page, 'first'), type(other, 'second')])
  const notice = (p: Page) => p.getByText('Someone else changed this template')
  await expect.poll(async () => (await notice(page).count()) + (await notice(other).count())).toBe(1)
  const loser = (await notice(page).isVisible()) ? page : other
  await expect(notice(loser)).toBeVisible()
  await loser.getByRole('button', { name: 'Load the latest' }).click()
  await expect(notice(loser)).toBeHidden()
  await expect(loser.getByRole('textbox', { name: 'HTML code' })).toContainText(loser === page ? '<!-- second -->' : '<!-- first -->')
})

test('another account in a second tab never sees the last person’s chats', async ({ page, context }) => {
  await open(page, '/chat')
  const mine = page.locator('a[href^="/chat/"]')
  await expect(mine.first()).toBeVisible()
  const hrefs = await mine.evaluateAll((all) => all.map((a) => a.getAttribute('href')))
  const other = await context.newPage()
  await other.goto('/')
  await other.getByRole('button', { name: /Maya/ }).click()
  await other.getByText('Sign out').click()
  await other.getByLabel('Email').fill('theo@fieldnote.example')
  await other.getByLabel('Password', { exact: true }).fill('pageflow')
  await other.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(other.getByRole('button', { name: /Theo/ })).toBeVisible()
  // No reload: the first tab follows on its own.
  await expect(page.getByRole('button', { name: /Theo/ })).toBeVisible()
  await expect(page).toHaveURL(/\/chat$/)
  for (const href of hrefs) await expect(page.locator(`a[href="${href}"]`)).toHaveCount(0)
})

test('signing out elsewhere asks to sign in, and goes back to the same screen', async ({ page, context }) => {
  await open(page, '/forms/form_brief/responses')
  await expect(page.getByText('Brightwell Solar').first()).toBeVisible()
  const other = await context.newPage()
  await other.goto('/')
  await other.getByRole('button', { name: /Maya/ }).click()
  await other.getByText('Sign out').click()
  await expect(page).toHaveURL(/\/sign-in\?next=/)
  await page.getByLabel('Email').fill('maya@fieldnote.example')
  await page.getByLabel('Password', { exact: true }).fill('pageflow')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/forms\/form_brief\/responses$/)
})

test('signing in never leads to another site, and opens private pages on the server', async ({ page }) => {
  await open(page, '/sign-in?next=//evil.example')
  await expect(page.getByRole('textbox', { name: 'Describe the page' })).toBeVisible()
  expect(new URL(page.url()).pathname).toBe('/')
  await page.route('**/open/harbour-and-oak', (route) => route.fulfill({ body: 'From the server' }))
  await page.goto('/sign-in?next=/open/harbour-and-oak')
  await expect(page.getByText('From the server')).toBeVisible()
})

test('a setup link creates the owner', async ({ page }) => {
  await page.goto('/setup/owner-setup')
  const workspace = page.getByLabel('Workspace name')
  await expect(workspace).toHaveValue('Fieldnote Studio')
  await workspace.fill('New Studio')
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(page.getByLabel('Your name')).toBeFocused()
  await page.getByLabel('Your name').fill('Ada Park')
  await page.getByLabel('Email').fill('ada@example.com')
  await page.getByLabel('Password', { exact: true }).fill('long enough')
  await page.getByRole('button', { name: 'Create workspace' }).click()
  await expect(page.getByRole('button', { name: /Ada Park/ })).toBeVisible()
  await expect(page.getByText('New Studio').first()).toBeVisible()
  await page.goto('/setup/owner-setup')
  await expect(page.getByRole('heading', { name: 'This setup link no longer works' })).toBeVisible()
})

test('two people can fill in one brief', async ({ page, context }) => {
  await open(page, '/projects/prj_wren/setup?step=template')
  await page.getByRole('radio', { name: /Lead generation/ }).check()
  await page.getByRole('button', { name: 'Continue' }).click()
  const other = await context.newPage()
  await other.goto('/projects/prj_wren/setup?step=review')
  const field = (p: Page, n: number) => p.getByRole('textbox').nth(n)
  await expect(field(other, 4)).toBeVisible()
  await Promise.all([field(page, 3).fill('Typed by the first'), field(other, 4).fill('Typed by the second')])
  for (const p of [page, other]) {
    await expect(field(p, 3)).toHaveValue('Typed by the first')
    await expect(field(p, 4)).toHaveValue('Typed by the second')
    await expect(p.getByText('Saved', { exact: true })).toBeVisible()
  }
})

test('typing updates the page without losing its place', async ({ page }) => {
  await content(page, '/projects/prj_harbour')
  const heading = preview(page).getByRole('heading', { level: 1 })
  await expect(heading).toHaveText('Kitchens built once')
  const title = page.getByRole('textbox', { name: 'Title' }).first()
  await page.locator('summary').evaluateAll((all) => all.forEach((s) => ((s.parentElement as HTMLDetailsElement).open = true)))
  const hero = page.getByRole('textbox').and(page.locator('textarea, input')).filter({ visible: true })
  const index = await hero.evaluateAll((all) => all.findIndex((el) => (el as HTMLInputElement).value === 'Kitchens built once'))
  await expect(title).toBeVisible()
  await hero.nth(index).fill('Kitchens for life')
  await expect(heading).toHaveText('Kitchens for life')
  // Saving what is already on screen doesn't load the page again.
  const shown = () => page.locator('iframe[data-shown="true"]').getAttribute('data-frame')
  const before = await shown()
  await allSaved(page)
  await page.waitForTimeout(800)
  expect(await shown()).toBe(before)
})

test('Back returns to the previous setup step', async ({ page }) => {
  await open(page, '/')
  await page.getByRole('textbox', { name: 'Describe the page' }).fill('A page')
  await page.getByRole('button', { name: 'Start project' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: 'Choose a template' })).toBeFocused()
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Start with the brief' })).toBeFocused()
  await page.goForward()
  await expect(page.getByRole('heading', { name: 'Choose a template' })).toBeVisible()
  await page.goBack()
  await page.goBack()
  await expect(page).toHaveURL(/\/$/)
})

test('messages over a dialog can be used, and focus survives unpublishing', async ({ page }) => {
  await open(page, '/projects/prj_harbour')
  await page.getByRole('button', { name: /^Publish/ }).first().click()
  const panel = page.getByRole('dialog', { name: 'Publish' })
  await panel.getByRole('button', { name: 'Unpublish' }).click()
  await page.getByRole('dialog', { name: 'Take this page offline?' }).getByRole('button', { name: 'Unpublish' }).click()
  await expect(panel.getByText('Your page is offline')).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Publish', level: 1 })).toBeFocused()
  await panel.getByRole('button', { name: 'Dismiss' }).click()
  await expect(panel).toBeVisible()
  await expect(panel.getByText('Your page is offline')).toBeHidden()
})

test('Stop in a second tab ends the work in the first', async ({ page, context }) => {
  await open(page, '/projects/prj_solene')
  await page.getByRole('textbox', { name: 'Ask for a change' }).fill('Make the headline shorter')
  const other = await context.newPage()
  await other.goto('/projects/prj_solene')
  await expect(other.getByRole('textbox', { name: 'Ask for a change' })).toBeEnabled()
  const title = await preview(page).getByRole('heading', { level: 1 }).innerText()
  await page.getByRole('button', { name: 'Send' }).click()
  await other.getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden()
  await page.waitForTimeout(2500)
  await expect(preview(page).getByRole('heading', { level: 1 })).toHaveText(title)
  await expect(other.getByRole('button', { name: 'Stop' })).toBeHidden()
})

test.describe('200% text on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })
  for (const path of ['/', '/chat', '/projects/prj_wren/setup?step=brief', '/projects/prj_wren/setup?step=review', '/templates/tpl_leadgen/edit', '/projects/prj_harbour'])
    test(path, async ({ page }) => {
      await open(page, path)
      await page.addStyleTag({ content: 'html{font-size:200% !important}' })
      await expect(page.locator('h1, textarea').first()).toBeAttached()
      await page.waitForTimeout(1200)
      if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/zoom-${path.replace(/\W+/g, '-')}.png` })
      // Every control is inside the screen, unless its own area scrolls sideways.
      const cut = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('button, a, input, textarea, select')]
          .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !el.closest('.sr-only, [aria-hidden], .cm-editor'))
          .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 1 && (r.right > innerWidth + 1 || r.left < -1) })
          .map((el) => el.getAttribute('aria-label') ?? el.textContent),
      )
      expect(cut).toEqual([])
    })
})

test('a message shown while a dialog closes doesn’t take the app down', async ({ page }) => {
  await open(page, '/templates/tpl_leadgen')
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByText('Edit details').click()
  const details = page.getByRole('dialog', { name: 'Template details' })
  await details.getByLabel('Name').fill('Studio two')
  await details.getByRole('button', { name: 'Save' }).click()
  await expect(details).toBeHidden()
  await expect(page.getByText('Details saved')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Studio two' })).toBeVisible()
})

test('closing History goes back to where it was opened', async ({ page }) => {
  await content(page, '/projects/prj_harbour')
  const history = page.getByRole('button', { name: 'History', exact: true })
  await history.click()
  await expect(page.getByRole('radio', { name: 'Content' })).toBeHidden()
  await history.click()
  await expect(page.getByRole('radio', { name: 'Content' })).toBeChecked()
})

test('a screen that couldn’t be downloaded is tried again, then asks for a reload', async ({ page }) => {
  let failures = 1
  await page.route('**/assets/ChatPage-*.js', (route) => (failures-- > 0 ? route.abort() : route.continue()))
  await open(page, '/chat')
  await expect(page.locator('a[href^="/chat/"]').first()).toBeVisible()
  expect(failures).toBeLessThan(0)
  failures = Infinity
  await page.reload()
  await expect(page.getByText('Reload to open this screen')).toBeVisible()
  failures = 0
  await page.getByRole('button', { name: 'Reload' }).click()
  await expect(page.locator('a[href^="/chat/"]').first()).toBeVisible()
})

test('someone in a project that was deleted is told, and keeps what they typed', async ({ page, context }) => {
  await content(page, '/projects/prj_harbour')
  await page.locator('summary').evaluateAll((all) => all.forEach((s) => ((s.parentElement as HTMLDetailsElement).open = true)))
  const other = await context.newPage()
  await other.goto('/')
  await other.getByRole('button', { name: /Harbour & Oak/ }).first().click()
  await other.getByRole('menuitem', { name: 'Delete' }).click()
  const title = page.getByRole('textbox', { name: 'Title' }).first()
  await title.fill('Typed at the last moment')
  await other.getByRole('button', { name: 'Delete project' }).click()
  await expect(page.getByRole('heading', { name: 'This was deleted' })).toBeVisible()
  await expect(title).toBeHidden()
  if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/deleted.png` })
  await page.getByRole('button', { name: 'Show what was open' }).click()
  await expect(title).toHaveValue('Typed at the last moment')
  await expect(page.getByText('nothing here can be saved')).toBeVisible()
  if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/deleted-shown.png` })
})

for (const width of [1440, 390])
  test(`long replies and requests stay inside a screen of ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page, '/chat/th_chat_1')
    await expect(page.getByText('What do the latest briefs have in common?')).toBeVisible()
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve) => { const r = indexedDB.open('pageflow-mock', 1); r.onsuccess = () => resolve(r.result) })
      const store = db.transaction('kv', 'readwrite').objectStore('kv')
      const data = await new Promise<{ messages: { id: string; parts: unknown[] }[] }>((resolve) => { const r = store.get('db'); r.onsuccess = () => resolve(r.result as never) })
      const cells = (text: string) => `| ${Array.from({ length: 8 }, (_, i) => `${text} ${i}`).join(' | ')} |`
      const code = `<main>\n${'  <p>A line of the page</p>\n'.repeat(60)}</main>`
      const details = [{ label: 'Name', before: 'Studio', value: 'Studio two' }, { label: 'index.html', before: code, value: `${code}<script src="https://cdn.example.com/${'a'.repeat(300)}.js"></script>` }]
      const target = { kind: 'template', id: 'tpl_leadgen', label: 'Studio' }
      const parts = [
        { type: 'tool', id: 'once', label: 'Created a share link', detail: '', status: 'done', target: null, once: `https://pages.example.com/share/${'x'.repeat(60)}` },
        { type: 'text', text: `## What I found\n\nSee [the guide](https://example.com/guide).\n\n${cells('Column')}\n${'| --- '.repeat(8)}|\n${cells('A longer value')}\n\n1. One\n2. Two` },
        { type: 'confirmation', id: 'conf', kind: 'destructive', title: 'Change the template “Studio”?', confirmLabel: 'Make the change', target, details, status: 'pending', expiresAt: new Date(Date.now() + 300_000).toISOString(), decidedBy: null },
      ]
      for (const m of data.messages) if (m.id === 'th_chat_1_2') m.parts = parts
      await new Promise((resolve) => { store.put(data, 'db').onsuccess = resolve })
      db.close()
    })
    await page.reload()
    await expect(page.getByRole('table')).toBeVisible()
    const inside = () => page.evaluate(() => {
      const wide = [...document.querySelectorAll<HTMLElement>('main button, main input, main pre, main h2, main [role="region"]')]
      return [document.documentElement.scrollWidth <= innerWidth, wide.filter((el) => el.checkVisibility() && el.getBoundingClientRect().right > innerWidth + 1).map((el) => el.outerHTML.slice(0, 100))]
    })
    expect(await inside()).toEqual([true, []])
    if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/reply-${width}.png` })
    const table = page.getByRole('region', { name: 'Table' })
    await table.scrollIntoViewIfNeeded()
    if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/table-${width}.png` })
    expect(await table.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    await page.getByRole('button', { name: /^Show all, .* of index.html, new$/ }).click()
    await expect(page.getByRole('region', { name: 'index.html, new' })).toContainText('cdn.example.com')
    expect(await inside()).toEqual([true, []])
    if (process.env['SHOTS']) await page.screenshot({ path: `${process.env['SHOTS']}/open-${width}.png` })
  })
