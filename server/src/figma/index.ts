import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { ApiError, type FigmaConnection, type Id } from '@pageflow/shared'
import { claudePath } from '../ai/claude/cli'
import { CLAUDE_ENV, NO_BROWSER } from '../ai/claude/options'
import { childEnv } from '../ai/env'
import { createPolicy, EgressProxy } from '../egress'
import { invalid } from '../http/errors'
import type { Api, Services } from '../services'
import { MINUTE, nowIso, safeEqual } from '../util'
import { CALL_MS, openFigma, type FigmaProcess, type FigmaTool } from './process'
import { accountIn, isFigma, toResult, type FigmaResult } from './result'

/**
 * Each member's own Figma account. Claude Code connects to Figma's MCP server, signs in and keeps
 * the login. Every member has a folder of their own for that, `<home>/figma/<userId>`, and a
 * process that only knows this folder, so nobody's run can reach somebody else's login.
 */

const FIGMA = 'https://mcp.figma.com/mcp'
/** As long as Claude Code waits. */
const SIGN_IN_MS = 5 * MINUTE
const WATCH_MS = 1000
/** Longer than any call, so a process never ends during one. */
const IDLE_MS = 5 * MINUTE

export interface Figma extends Api<'figma'> {
  isConnected: (userId: Id) => boolean
  /** The login was there and stopped working. */
  isExpired: (userId: Id) => boolean
  /** One of Figma's reading tools, as this member. Throws an `ApiError` that says what to do. */
  read: (userId: Id, tool: FigmaTool, args: Record<string, unknown>, signal: AbortSignal) => Promise<FigmaResult>
  /** Deletes the login of someone who isn't a member any more. */
  forget: (userId: Id) => void
}

/** `connection.json`. The login itself is Claude Code's business. */
interface Login {
  account: string | null
  connectedAt: string
  expired: boolean
}
interface SignIn {
  process: FigmaProcess
  state: string
  timer: NodeJS.Timeout
  finishing: Promise<void> | null
}
interface Running {
  process: Promise<FigmaProcess>
  idle?: NodeJS.Timeout
}

const problem = {
  disconnected: () => new ApiError('forbidden', 'Figma isn’t connected. The member can connect it in Settings → Connections.'),
  expired: () => new ApiError('expired', 'The Figma connection has expired. The member can reconnect it in Settings → Connections.'),
  limit: () => new ApiError('rate_limited', 'Figma’s limit for this account is reached. It depends on the member’s Figma plan and seat. Try again later.'),
  access: () => new ApiError('forbidden', 'Figma didn’t allow this. The member’s Figma account may not be able to open the file, or the file or frame doesn’t exist.'),
  unreachable: () => new ApiError('network', 'Figma can’t be reached right now. Try again in a moment.'),
  over: () => new ApiError('expired', 'This sign-in has ended. Start again.'),
  failed: () => new ApiError('network', 'Figma didn’t complete the sign-in. Start again.'),
}
const LIMIT = /rate.?limit|too many requests|limit (?:was |has been )?(?:reached|exceeded)|(?:reached|exceeded|hit) .{0,60}limit/i
const NO_ACCESS = /\b(?:403|404)\b|permission|forbidden|not found|(?:no|have|without|denied) access|access denied|could(?: not|n.t) (?:be )?access/i
const refusal = (said: string) => (LIMIT.test(said) ? problem.limit() : NO_ACCESS.test(said) ? problem.access() : null)

/** `url` is only for tests, which bring their own Figma. */
export function createFigma(s: Services, { url = FIGMA } = {}): Figma {
  const { config, log, bus, audit } = s
  const root = join(config.homeDir, 'figma')
  const proxy = new EgressProxy({ policy: createPolicy(config), log })
  /** The object stands for the connection: after a wait, another one here means that it was replaced or removed. */
  const logins = new Map<Id, Login | null>()
  const signIns = new Map<Id, SignIn>()
  /** One per member, because two would renew the same login at the same time. */
  const processes = new Map<Id, Running>()
  /** Processes that are ending and folders that are being deleted. The next process waits for that. */
  const ending = new Map<Id, Promise<void>>()
  /** The last call of each member. Calls at the same time would make Claude Code renew the login twice with the same token. */
  const calls = new Map<Id, Promise<unknown>>()
  let stopped = false

  // ── What we remember ──────────────────────────────────────────────────────

  const folder = (userId: Id) => join(root, userId)
  const fileOf = (userId: Id) => join(folder(userId), 'connection.json')
  function load(userId: Id): Login | null {
    const known = logins.get(userId)
    if (known !== undefined) return known
    let login: Login | null = null
    try {
      login = JSON.parse(readFileSync(fileOf(userId), 'utf8')) as Login
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('a Figma connection can’t be read', { userId })
    }
    logins.set(userId, login)
    return login
  }
  function save(userId: Id, login: Login): void {
    writeFileSync(`${fileOf(userId)}.new`, JSON.stringify(login), { mode: 0o600 })
    renameSync(`${fileOf(userId)}.new`, fileOf(userId))
    logins.set(userId, login)
    bus.change('figma', null, userId)
  }
  const view = (login: Login | null): FigmaConnection =>
    login ? { status: login.expired ? 'expired' : 'connected', account: login.account, connectedAt: login.connectedAt } : { status: 'disconnected', account: null, connectedAt: null }

  // ── Processes ─────────────────────────────────────────────────────────────

  async function open(userId: Id): Promise<FigmaProcess> {
    const configDir = join(folder(userId), 'claude')
    mkdirSync(configDir, { recursive: true, mode: 0o700 })
    const env = childEnv({ home: join(configDir, 'home'), proxyUrl: await proxy.urlFor('figma', ['figma.com']), set: { ...CLAUDE_ENV, ...NO_BROWSER, CLAUDE_CONFIG_DIR: configDir } })
    // The proxy has no way to this computer, where the Figma of a test is.
    if (url !== FIGMA) env['NO_PROXY'] = env['no_proxy'] = '127.0.0.1'
    return openFigma({ claudePath: claudePath(config), env, cwd: join(folder(userId), 'work'), url })
  }
  function next(userId: Id, work: () => Promise<void>): Promise<void> {
    const done: Promise<void> = (ending.get(userId) ?? Promise.resolve())
      .then(work)
      .catch(() => log.warn('a Figma folder couldn’t be cleaned up', { userId }))
      .finally(() => {
        if (ending.get(userId) === done) ending.delete(userId)
      })
    ending.set(userId, done)
    return done
  }
  /** From now on nobody gets this process. */
  function take(userId: Id): Promise<FigmaProcess | null> {
    const running = processes.get(userId)
    processes.delete(userId)
    clearTimeout(running?.idle)
    return running?.process.catch(() => null) ?? Promise.resolve(null)
  }
  function close(userId: Id): Promise<void> {
    const process = take(userId)
    return next(userId, async () => (await process)?.close())
  }
  function rest(userId: Id, running: Running): void {
    clearTimeout(running.idle)
    running.idle = setTimeout(() => {
      if (processes.get(userId) !== running) return
      if (signIns.has(userId)) rest(userId, running)
      else void close(userId)
    }, IDLE_MS).unref()
  }
  async function processOf(userId: Id): Promise<FigmaProcess> {
    while (ending.has(userId)) await ending.get(userId)
    if (stopped || !s.users.find(userId)) throw new Error('Nobody needs this any more')
    let running = processes.get(userId)
    if (!running) {
      const made: Running = { process: open(userId) }
      const gone = () => {
        if (processes.get(userId) === made) void close(userId)
      }
      made.process.then((p) => p.exited).then(gone, gone)
      processes.set(userId, made)
      running = made
    }
    rest(userId, running)
    return running.process
  }

  /** Nothing uses the login from now on. Signing out at Figma and deleting the folder take a moment, and nobody waits for them. */
  function remove(userId: Id): void {
    const finishing = signIns.get(userId)?.finishing
    endSignIn(userId)
    logins.set(userId, null)
    const running = take(userId)
    if (existsSync(folder(userId))) {
      rmSync(fileOf(userId), { force: true })
      void next(userId, async () => {
        // A login that arrives now would stay valid at Figma.
        await finishing?.catch(() => undefined)
        const process = (await running) ?? (await open(userId).catch(() => null))
        await process?.signOut().catch(() => log.warn('Claude Code couldn’t sign out of Figma', { userId }))
        await process?.close()
        await rm(folder(userId), { recursive: true, force: true, maxRetries: 5 })
      })
    }
    bus.change('figma', null, userId)
  }

  // The server can stop while a login is being deleted, and a database can be replaced by another one.
  s.lifecycle.onStart('figma logins', () => {
    if (!existsSync(root)) return
    for (const name of readdirSync(root)) {
      // Pageflow once kept the logins itself, in files.
      if (!statSync(join(root, name)).isDirectory()) rmSync(join(root, name), { force: true })
      else if (!s.users.find(name) || !load(name)) remove(name)
    }
  })
  s.lifecycle.onStop('figma', async () => {
    stopped = true
    for (const userId of signIns.keys()) endSignIn(userId)
    for (const userId of processes.keys()) void close(userId)
    await Promise.all(ending.values())
    await proxy.stop()
  })

  // ── Signing in ────────────────────────────────────────────────────────────

  function endSignIn(userId: Id): void {
    clearTimeout(signIns.get(userId)?.timer)
    signIns.delete(userId)
  }
  /** Also ends Claude Code's part. What was there before stays. */
  function cancel(userId: Id): void {
    if (!signIns.has(userId)) return
    if (!load(userId)) return remove(userId)
    endSignIn(userId)
    void close(userId)
  }
  /** Claude Code has a login. Whoever disconnects or cancels meanwhile doesn't get it: `remove` signs it out. */
  async function finish(userId: Id, signIn: SignIn): Promise<void> {
    let now = await signIn.process.look()
    if (now.status !== 'connected') now = await signIn.process.reconnect()
    if (now.status !== 'connected') throw problem.failed()
    // The name is only for the member to see.
    const account = await signIn.process.whoami().then((answer) => (answer.isError ? null : accountIn(answer.content)), () => null)
    if (signIns.get(userId) !== signIn) throw problem.over()
    endSignIn(userId)
    save(userId, { account, connectedAt: nowIso(), expired: false })
    audit.record(userId, 'figma.connected')
  }
  /** On this computer the browser comes back to Claude Code directly. */
  async function watch(userId: Id, signIn: SignIn): Promise<void> {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, WATCH_MS).unref())
      if (signIns.get(userId) !== signIn || signIn.finishing) return
      const { status } = await signIn.process.look()
      if (signIns.get(userId) !== signIn || signIn.finishing) return
      if (status === 'connected') return (signIn.finishing = finish(userId, signIn))
    }
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  function expire(userId: Id, login: Login): ApiError {
    if (logins.get(userId) !== login) return problem.disconnected()
    login.expired = true
    save(userId, login)
    void close(userId)
    return problem.expired()
  }
  function inTurn<T>(userId: Id, work: () => Promise<T>): Promise<T> {
    const mine = (calls.get(userId) ?? Promise.resolve()).then(work)
    const settled = mine.then(() => undefined, () => undefined)
    calls.set(userId, settled)
    return mine
  }
  async function ask(userId: Id, login: Login, tool: FigmaTool, args: Record<string, unknown>, signal: AbortSignal) {
    // It may have waited for other calls.
    signal.throwIfAborted()
    if (logins.get(userId) !== login) throw problem.disconnected()
    if (login.expired) throw problem.expired()
    const process = await processOf(userId)
    for (let again = false; ; again = true) {
      let now: Awaited<ReturnType<FigmaProcess['reconnect']>> = await process.look()
      if (now.status !== 'connected') now = await process.reconnect()
      if (now.status !== 'connected') throw now.unreachable ? problem.unreachable() : expire(userId, login)
      if (!now.tools?.some((t) => t.name === tool && t.annotations?.readOnly === true)) throw new ApiError('not_found', 'Figma doesn’t offer this any more.')
      try {
        return await process.call(tool, args)
      } catch (e) {
        // Claude Code renews the login by itself. When that fails, connecting again shows whether it is gone.
        if (again || (await process.look()).status !== 'needs-auth') throw e
      }
    }
  }

  return {
    get: ({ userId }) => view(load(userId)),

    async connect({ userId }) {
      if (view(load(userId)).status === 'connected') throw new ApiError('conflict', 'Figma is already connected.')
      cancel(userId)
      try {
        const process = await processOf(userId)
        // An expired login can work again after a moment in which Figma was away. Claude Code would use it and offer no sign-in.
        if (load(userId)) {
          await process.look()
          await process.signOut()
        }
        const address = await process.signIn()
        if (!isFigma(address, url)) throw new Error('This isn’t Figma’s sign-in page')
        const signIn: SignIn = { process, state: new URL(address).searchParams.get('state') ?? '', timer: setTimeout(() => cancel(userId), SIGN_IN_MS).unref(), finishing: null }
        endSignIn(userId)
        signIns.set(userId, signIn)
        watch(userId, signIn).catch(() => {
          if (signIns.get(userId) === signIn) cancel(userId)
        })
        return { url: address }
      } catch {
        log.warn('a Figma sign-in couldn’t start', { userId })
        throw problem.unreachable()
      }
    },

    async complete({ userId }, address) {
      const signIn = signIns.get(userId)
      // It may have finished by itself while the member was copying.
      if (!signIn) {
        const now = view(load(userId))
        if (now.status === 'connected') return now
        throw problem.over()
      }
      const query = URL.parse(address.trim())?.searchParams
      if (!query?.get('state')) throw invalid({ address: 'Copy the whole address of the last page. It starts with http://localhost.' })
      if (!signIn.state || !safeEqual(query.get('state')!, signIn.state)) throw invalid({ address: 'This address is from another sign-in. Use the page that this one opened.' })
      if (query.get('error') === 'access_denied') {
        cancel(userId)
        throw new ApiError('expired', 'You didn’t allow access in Figma. Start again if that was a mistake.')
      }
      signIn.finishing ??= signIn.process.submit(address.trim()).then(() => finish(userId, signIn))
      try {
        await signIn.finishing
      } catch (e) {
        if (signIns.get(userId) === signIn) cancel(userId)
        log.warn('a Figma sign-in failed', { userId })
        throw e instanceof ApiError ? e : problem.failed()
      }
      return view(load(userId))
    },

    cancel: ({ userId }) => cancel(userId),

    disconnect({ userId }) {
      const had = load(userId)
      remove(userId)
      if (had) audit.record(userId, 'figma.disconnected')
    },

    isConnected: (userId) => view(load(userId)).status === 'connected',
    isExpired: (userId) => view(load(userId)).status === 'expired',

    async read(userId, tool, args, signal) {
      const login = load(userId)
      if (!login) throw problem.disconnected()
      if (login.expired) throw problem.expired()
      let result: FigmaResult
      try {
        result = await toResult(tool, await inTurn(userId, () => ask(userId, login, tool, args, signal)), url, AbortSignal.any([signal, AbortSignal.timeout(CALL_MS)]))
      } catch (e) {
        // Whoever disconnects in the meantime doesn't want the answer used.
        if (logins.get(userId) !== login) throw problem.disconnected()
        if (e instanceof ApiError) throw e
        log.warn('Figma couldn’t be read', { userId, tool })
        throw refusal(e instanceof Error ? e.message : '') ?? problem.unreachable()
      }
      if (logins.get(userId) !== login) throw problem.disconnected()
      const refused = result.isError ? refusal(result.text) : null
      if (refused) throw refused
      return result
    },

    forget: remove,
  }
}
