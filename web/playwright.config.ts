import { defineConfig, devices } from '@playwright/test'

const port = 4173
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  forbidOnly: Boolean(process.env['CI']),
  reporter: 'list',
  fullyParallel: true,
  use: { baseURL: `http://localhost:${port}`, trace: 'retain-on-failure', ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
  webServer: { command: `pnpm build && pnpm preview --port ${port} --strictPort`, port, reuseExistingServer: false, timeout: 120_000 },
})
