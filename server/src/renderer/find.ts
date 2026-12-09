import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const INSTALLED: Partial<Record<NodeJS.Platform, string[]>> = {
  darwin: ['Google Chrome', 'Chromium', 'Microsoft Edge'].map((name) => `/Applications/${name}.app/Contents/MacOS/${name}`),
  linux: ['chromium', 'chromium-browser', 'google-chrome-stable', 'google-chrome', 'microsoft-edge'].map((name) => `/usr/bin/${name}`),
}
const windowsInstalls = (env: NodeJS.ProcessEnv) =>
  [env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['LOCALAPPDATA']].flatMap((root) =>
    root ? ['Google/Chrome/Application/chrome.exe', 'Chromium/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'].map((path) => join(root, path)) : [],
  )

/** Browsers that `playwright install` downloaded, newest first. */
function playwrightInstalls(env: NodeJS.ProcessEnv): string[] {
  const { platform } = process
  const cache =
    env['PLAYWRIGHT_BROWSERS_PATH'] ||
    (platform === 'win32' ? join(env['LOCALAPPDATA'] ?? homedir(), 'ms-playwright') : platform === 'darwin' ? join(homedir(), 'Library/Caches/ms-playwright') : join(homedir(), '.cache/ms-playwright'))
  if (!existsSync(cache)) return []
  const mac = ['chrome-mac/Chromium.app/Contents/MacOS/Chromium', ...['arm64', 'x64'].map((cpu) => `chrome-mac-${cpu}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`)]
  const inside = platform === 'win32' ? ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe'] : platform === 'darwin' ? mac : ['chrome-linux64/chrome', 'chrome-linux/chrome']
  return readdirSync(cache)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)))
    .flatMap((name) => inside.map((path) => join(cache, name, path)))
}

/** The browser to use: the one that was set, an installed Chrome, Chromium or Edge, then Playwright's. */
export function findChromium(chosen: string | null = null, env: NodeJS.ProcessEnv = process.env): string | null {
  if (chosen) return chosen
  const installed = process.platform === 'win32' ? windowsInstalls(env) : (INSTALLED[process.platform] ?? [])
  return installed.find((path) => existsSync(path)) ?? playwrightInstalls(env).find((path) => existsSync(path)) ?? null
}
