import { fork, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'

const root = resolve(import.meta.dirname, '../..')
const PORT = 4392
export const INBOX = 'http://localhost:4393'
export const APP = `http://pageflow.localhost:${PORT}`
export const PUBLIC = `http://preview.localhost:${PORT}`
export const PRIVATE = `http://pf.localhost:${PORT}`

/** The real server on an empty folder, with production settings and the built web app. Only the AI is played. */
export class TestServer {
  readonly dir = mkdtempSync(join(tmpdir(), 'pageflow-e2e-'))
  /** Warnings and errors. A test that passes leaves none. */
  readonly problems: string[] = []
  #child: ChildProcess | null = null

  async start(): Promise<{ setupLink: string | null }> {
    const tsx = pathToFileURL(createRequire(join(root, 'server/package.json')).resolve('tsx')).href
    const child = fork(join(root, 'server/test/e2e/serve.ts'), {
      cwd: join(root, 'server'),
      execArgv: ['--disable-warning=ExperimentalWarning', '--import', tsx],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PAGEFLOW_PORT: String(PORT),
        PAGEFLOW_APP_URL: APP,
        PAGEFLOW_PUBLIC_URL: PUBLIC,
        PAGEFLOW_PRIVATE_URL: PRIVATE,
        PAGEFLOW_INBOX_PORT: new URL(INBOX).port,
        PAGEFLOW_WEB_DIR: join(root, 'web/dist'),
        PAGEFLOW_DATA_DIR: join(this.dir, 'data'),
        PAGEFLOW_HOME_DIR: join(this.dir, 'home'),
        PAGEFLOW_CHROMIUM_PATH: chromium.executablePath(),
      },
    })
    this.#child = child
    for (const out of [child.stdout, child.stderr])
      out?.setEncoding('utf8').on('data', (text: string) => this.problems.push(...text.split('\n').filter((line) => line.trim() && !/"level":"(info|debug)"/.test(line))))
    return new Promise((ready, failed) => {
      child.once('message', (message) => ready(message as { setupLink: string | null }))
      child.once('exit', () => failed(new Error(`The server didn’t start:\n${this.problems.join('\n')}`)))
    })
  }
  async stop(how: 'cleanly' | 'crash' = 'cleanly'): Promise<void> {
    const child = this.#child
    this.#child = null
    if (!child || child.exitCode !== null) return
    const ended = new Promise((done) => child.once('exit', done))
    if (how === 'crash') child.kill('SIGKILL')
    else child.send('stop')
    await ended
  }
  remove(): void {
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
}
