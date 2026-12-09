import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ApiError, type AiConnection, type ClaudeSignIn } from '@pageflow/shared'
import { invalid } from '../../http/errors'
import type { Logger } from '../../log'
import { MINUTE } from '../../util'
import { run, start } from '../cli'
import type { ConnectionState } from '../connection'
import { childEnv } from '../env'
import { CLAUDE_ENV } from './options'

const LINK_WAIT_MS = 20_000
const CODE_WAIT_MS = 60_000
const SIGN_IN_MS = 10 * MINUTE

/** What `claude auth status --json` prints. */
interface CliStatus {
  loggedIn?: boolean
  authMethod?: string
  apiKeySource?: string
  apiProvider?: string
  email?: string
  subscriptionType?: string
}
type Login = Pick<AiConnection, 'account' | 'plan'>

/** Null for anything that isn't a subscription: no login, an API key, or somebody else's cloud. */
export function subscriptionLogin(s: CliStatus): Login | null {
  if (!s.loggedIn || (s.apiKeySource && s.apiKeySource !== 'none') || (s.apiProvider && s.apiProvider !== 'firstParty')) return null
  if (s.authMethod === 'oauth_token') return { account: null, plan: 'Setup token' }
  if (s.authMethod !== 'claude.ai') return null
  const plan = s.subscriptionType
  return { account: s.email ?? null, plan: plan ? `Claude ${plan.charAt(0).toUpperCase()}${plan.slice(1)}` : 'Claude' }
}

/** The address the owner opens. Only a page of Anthropic's is passed on. */
export function signInLink(line: string): string | null {
  const url = URL.parse(line.trim())
  return url?.protocol === 'https:' && !url.username && /(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/.test(url.hostname) ? url.href : null
}

interface Pending {
  child: ReturnType<typeof start>
  exited: Promise<number | null>
  timer: NodeJS.Timeout
}

/**
 * Signs in with the CLI's own flow and never reads the files it keeps the login in. The other
 * way is a token from `claude setup-token`, which we keep ourselves, readable only by us.
 */
export class ClaudeAuth {
  readonly #tokenFile: string
  readonly #cwd: string
  #token: string | null
  #pending: Pending | null = null

  constructor(
    private readonly o: {
      path: string
      /** The CLI's own folder for its login and sessions. */
      configDir: string
      homeDir: string
      proxyUrl: () => Promise<string>
      state: ConnectionState
      log: Logger
      /** One short turn, because only using a token shows whether it works. Returns what went wrong. */
      tryOut: (cwd: string) => Promise<string | null>
    },
  ) {
    this.#tokenFile = join(o.homeDir, 'claude-token')
    this.#cwd = join(o.homeDir, 'claude-work')
    try {
      this.#token = readFileSync(this.#tokenFile, 'utf8').trim() || null
    } catch {
      this.#token = null
    }
  }

  /** For every `claude` process. */
  async env(o: { token: boolean } = { token: true }): Promise<Record<string, string>> {
    const set = { ...CLAUDE_ENV, CLAUDE_CONFIG_DIR: this.o.configDir, ...(o.token && this.#token ? { CLAUDE_CODE_OAUTH_TOKEN: this.#token } : {}) }
    return childEnv({ home: join(this.o.configDir, 'home'), proxyUrl: await this.o.proxyUrl(), set })
  }

  async login(): Promise<Login | null> {
    const { stdout, stderr, code } = await run(this.o.path, ['auth', 'status', '--json'], { env: await this.env(), cwd: this.#work() })
    try {
      return subscriptionLogin(JSON.parse(stdout) as CliStatus)
    } catch {
      throw new Error(`Claude Code didn’t say whether it is signed in (exit code ${code}): ${hideSecrets(stderr).slice(0, 300)}`)
    }
  }

  async start(): Promise<ClaudeSignIn> {
    this.cancel()
    const env = await this.env({ token: false })
    // The server has no browser, and on a computer the owner's is the right one.
    env['BROWSER'] = process.platform === 'win32' ? 'none' : 'true'
    const child = start(this.o.path, ['auth', 'login', '--claudeai'], { env, cwd: this.#work() })
    const exited = new Promise<number | null>((resolve) => {
      child.on('error', () => resolve(null))
      child.on('close', resolve)
    })
    child.stdin.on('error', () => undefined)
    child.stderr.resume()
    const pending: Pending = { child, exited, timer: setTimeout(() => this.cancel(), SIGN_IN_MS).unref() }
    this.#pending = pending
    void exited.then(() => {
      if (this.#pending === pending) this.cancel()
    })
    const url = await new Promise<string | null>((resolve) => {
      let text = ''
      child.stdout.on('data', (d: Buffer) => {
        text = (text + d.toString()).slice(-32_768)
        const lines = text.split(/\r?\n/).slice(0, -1)
        const link = lines.flatMap((line) => line.match(/https:\/\/\S+/g) ?? []).map(signInLink).find((l) => l !== null)
        if (link) resolve(link)
      })
      void exited.then(() => resolve(null))
      setTimeout(() => resolve(null), LINK_WAIT_MS).unref()
    })
    if (url) return { url }
    if (this.#pending === pending) this.cancel()
    throw new ApiError('ai_unavailable', 'Claude didn’t give a sign-in link. Try again, or use a setup token.')
  }

  /** The code goes to the CLI and nowhere else. */
  async complete(code: string): Promise<AiConnection> {
    const pending = this.#pending
    if (!pending) throw new ApiError('expired', 'This sign-in has expired. Start again.')
    const wrong = () => invalid({ code: 'That code didn’t work. Start again to get a new one.' })
    if (/\s/.test(code)) throw invalid({ code: 'That code didn’t work. Copy the whole code and try again.' })
    this.#pending = null
    clearTimeout(pending.timer)
    pending.child.stdin.write(`${code}\n`)
    const late = setTimeout(() => pending.child.kill('SIGKILL'), CODE_WAIT_MS)
    const exit = await pending.exited
    clearTimeout(late)
    if (exit !== 0) throw wrong()
    // A login replaces a token from before.
    const token = this.#token
    this.#token = null
    const login = await this.login()
    if (!login) {
      this.#token = token
      throw new ApiError('ai_unavailable', 'This account has no Claude subscription that can be used here.')
    }
    rmSync(this.#tokenFile, { force: true })
    return this.o.state.connect(login)
  }
  cancel(): void {
    if (!this.#pending) return
    clearTimeout(this.#pending.timer)
    this.#pending.child.kill('SIGKILL')
    this.#pending = null
  }

  async saveToken(token: string): Promise<AiConnection> {
    if (!/^sk-ant-oat[\w-]{10,2000}$/.test(token)) throw invalid({ token: 'This isn’t a complete setup token. Copy it again.' })
    this.cancel()
    const before = this.#token
    this.#token = token
    const problem = await this.o.tryOut(this.#work()).catch((err: unknown) => String(err))
    if (problem !== null) {
      this.#token = before
      this.o.log.warn('a Claude setup token was refused', { problem: hideSecrets(problem).slice(0, 300) })
      throw invalid({ token: 'Claude didn’t accept this token. Create a new one and try again.' })
    }
    mkdirSync(this.o.homeDir, { recursive: true })
    writeFileSync(`${this.#tokenFile}.new`, token, { mode: 0o600 })
    renameSync(`${this.#tokenFile}.new`, this.#tokenFile)
    return this.o.state.connect({ account: null, plan: 'Setup token' })
  }

  async signOut(): Promise<void> {
    this.cancel()
    this.#token = null
    rmSync(this.#tokenFile, { force: true })
    const { code, stderr } = await run(this.o.path, ['auth', 'logout'], { env: await this.env(), cwd: this.#work() })
    if (code !== 0) this.o.log.warn('Claude Code couldn’t sign out', { code, stderr: hideSecrets(stderr).slice(0, 300) })
    // Whatever the CLI says, a login must not stay behind.
    rmSync(join(this.o.configDir, '.credentials.json'), { force: true })
    this.o.state.disconnect()
  }

  #work(): string {
    mkdirSync(this.#cwd, { recursive: true })
    return this.#cwd
  }
}

const hideSecrets = (text: string) => text.replace(/https?:\/\/\S+/g, '[link]').replace(/sk-ant-[\w-]+/g, '[token]')
