import { defineConfig, devices } from '@playwright/test'

/** The built app with the real server. Run `npm run build` first. `e2e/` tests the interface alone. */
export default defineConfig({
  testDir: './e2e-real',
  timeout: 240_000,
  expect: { timeout: 20_000 },
  forbidOnly: Boolean(process.env['CI']),
  reporter: 'list',
  workers: 1,
  use: { actionTimeout: 20_000, trace: 'retain-on-failure', ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
})
