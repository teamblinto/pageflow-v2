import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { ApiError, type AiConnection, type CodexSignIn } from '@pageflow/shared'
import type { Logger } from '../../log'
import { errorText, isoIn, MINUTE } from '../../util'
import type { ConnectionState } from '../connection'
import { hideSecrets } from '../secrets'
import { CodexUnavailable, type AppServer } from './appServer'
import { json, text, type Json } from '../json'

const SIGN_IN_MS = 15 * MINUTE
const NOT_ALLOWED = /device code login is not enabled|device code request failed with status 40[34]/i

const tryAgain = () => new ApiError('ai_unavailable', 'ChatGPT sign-in didn’t work. Try again.')
const expired = () => new ApiError('expired', 'This code has expired. Get a new one.')
const failure = (message: string) => (NOT_ALLOWED.test(message) ? new ApiError('ai_unavailable', 'ChatGPT doesn’t allow sign-in with a code for this account. Turn it on in ChatGPT’s security settings, then try again.') : tryAgain())

const PLANS: Record<string, string> = { free: 'Free', go: 'Go', plus: 'Plus', pro: 'Pro', prolite: 'Pro', promax: 'Pro', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' }
type Login = Pick<AiConnection, 'account' | 'plan'>

/** Null for anything that isn't a ChatGPT plan: no login, an API key, or somebody else's cloud. */
export function chatGptLogin(account: Json): Login | null {
  if (account['type'] !== 'chatgpt') return null
  const plan = PLANS[text(account['planType'])]
  return { account: text(account['email']) || null, plan: plan ? `ChatGPT ${plan}` : 'ChatGPT' }
}

interface Pending {
  loginId: string
  result: PromiseWithResolvers<AiConnection>
  timer: NodeJS.Timeout
}

/** Signs in with a code that the owner types on OpenAI's page. Codex keeps the login, and we never read it. */
export class CodexAuth {
  #pending: Pending | null = null

  constructor(private readonly o: { server: AppServer; home: string; state: ConnectionState; log: Logger }) {
    o.server.listen({
      notify: (method, p) => {
        const pending = this.#pending
        if (method === 'account/login/completed' && pending && pending.loginId === p['loginId']) void this.#completed(pending, p)
      },
    })
  }

  async login(): Promise<Login | null> {
    return chatGptLogin(json((await this.o.server.request('account/read', { refreshToken: false }))['account']))
  }

  async start(): Promise<CodexSignIn> {
    this.cancel()
    let answer: Json
    try {
      answer = await this.o.server.request('account/login/start', { type: 'chatgptDeviceCode' })
    } catch (err) {
      this.o.log.warn('Codex sign-in didn’t start', { err: hideSecrets(errorText(err)) })
      throw err instanceof CodexUnavailable ? new ApiError('ai_unavailable', err.message) : failure(errorText(err))
    }
    const loginId = text(answer['loginId'])
    const userCode = text(answer['userCode']).trim()
    const url = URL.parse(text(answer['verificationUrl']))
    if (!loginId || !/^[\w-]{4,40}$/.test(userCode) || url?.protocol !== 'https:' || url.username || !/(^|\.)(openai|chatgpt)\.com$/.test(url.hostname)) throw tryAgain()
    // Another one may have started in the meantime. The last one counts.
    this.cancel()
    const result = Promise.withResolvers<AiConnection>()
    result.promise.catch(() => undefined)
    this.#pending = { loginId, result, timer: setTimeout(() => this.cancel(), SIGN_IN_MS).unref() }
    return { verificationUrl: url.href, userCode, expiresAt: isoIn(SIGN_IN_MS) }
  }
  async poll(ms: number): Promise<AiConnection | null> {
    if (!this.#pending) throw expired()
    const late = Promise.withResolvers<null>()
    const timer = setTimeout(() => late.resolve(null), ms)
    try {
      return await Promise.race([this.#pending.result.promise, late.promise])
    } finally {
      clearTimeout(timer)
    }
  }
  cancel(): void {
    const pending = this.#pending
    if (!pending) return
    this.#pending = null
    clearTimeout(pending.timer)
    pending.result.reject(expired())
    // After a finished sign-in this does nothing.
    this.o.server.request('account/login/cancel', { loginId: pending.loginId }).catch(() => undefined)
  }
  async signOut(): Promise<void> {
    this.cancel()
    await this.o.server.request('account/logout').catch((err: unknown) => this.o.log.warn('Codex couldn’t sign out', { err: hideSecrets(errorText(err)) }))
    // Whatever Codex says, a login must not stay behind, neither on disk nor in memory.
    rmSync(join(this.o.home, 'auth.json'), { force: true })
    await this.o.server.restart()
    this.o.state.disconnect()
  }

  async #completed({ result, timer }: Pending, p: Json): Promise<void> {
    clearTimeout(timer)
    if (p['success'] !== true) return result.reject(failure(text(p['error'])))
    try {
      // Only a new process asks for the models of this account.
      await this.o.server.restart()
      const login = await this.login()
      if (login) result.resolve(this.o.state.connect(login))
      else result.reject(new ApiError('ai_unavailable', 'This account has no ChatGPT plan that can be used here.'))
    } catch (err) {
      this.o.log.warn('Codex signed in but can’t be used', { err: hideSecrets(errorText(err)) })
      result.reject(tryAgain())
    }
  }
}
