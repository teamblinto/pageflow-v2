import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Logger } from '../../log'
import { errorText } from '../../util'
import { endProcess, run, start } from '../cli'
import { hideSecrets, stderrTail } from '../secrets'
import { CODEX_VERSION, serverArgs, writeCatalog } from './config'
import { json, text, type Json } from '../json'

/** Codex can't run on this server at all. The message is for the owner. */
export class CodexUnavailable extends Error {}
/** Codex answered a request with an error. */
export class CodexError extends Error {
  constructor(
    message: string,
    readonly data: unknown,
  ) {
    super(message)
  }
}

export interface AppServerOptions {
  path: string
  home: string
  cwd: string
  env: () => Promise<Record<string, string>>
  log: Logger
  /** More settings, for a test's own model. */
  config?: readonly string[]
}
interface Listener {
  notify?: (method: string, params: Json) => void
  /** Null leaves a tool call to the others. */
  toolCall?: (params: Json) => Promise<Json> | null
  exit?: () => void
}
interface Running {
  child: ChildProcessWithoutNullStreams
  closed: Promise<void>
  pending: Map<number, PromiseWithResolvers<unknown>>
}
const REQUEST_MS = 60_000
const RESTART_MS = 1000

/**
 * One `codex app-server` for all turns, because only one process may renew the login. It speaks
 * JSON-RPC in lines, starts when it is first needed and starts again after a crash.
 */
export class AppServer {
  #starting: Promise<Running> | null = null
  #running: Running | null = null
  #startedAt = 0
  #stopped = false
  #id = 0
  readonly #listeners = new Set<Listener>()

  constructor(private readonly o: AppServerOptions) {}

  listen(listener: Listener): () => void {
    this.#listeners.add(listener)
    return () => void this.#listeners.delete(listener)
  }
  async request(method: string, params?: Json, timeoutMs = REQUEST_MS): Promise<Json> {
    if (this.#stopped) throw new Error('The server is stopping')
    this.#starting ??= this.#start().catch((err: unknown) => {
      this.#starting = null
      throw err
    })
    return this.#send(await this.#starting, method, params, timeoutMs)
  }
  /** Ends the process. The next request starts a new one. */
  async restart(): Promise<void> {
    const running = this.#running
    if (!running) return
    endProcess(running.child)
    await running.closed
  }
  async stop(): Promise<void> {
    this.#stopped = true
    const ended = (async () => {
      await this.restart()
      await this.#starting?.catch(() => undefined)
      await this.restart()
    })()
    await Promise.race([ended, sleep(5000, undefined, { ref: false })])
  }

  async #start(): Promise<Running> {
    const { path, home, cwd, log } = this.o
    await sleep(Math.max(0, this.#startedAt + RESTART_MS - Date.now()))
    this.#startedAt = Date.now()
    for (const dir of [home, cwd]) mkdirSync(dir, { recursive: true, mode: 0o700 })
    const env = await this.o.env()
    const { code, stdout } = await run(path, ['--version'], { env, cwd })
    const version = /\d+\.\d+\.\d+\S*/.exec(stdout)?.[0]
    if (code !== 0 || !version) throw new CodexUnavailable('Codex isn’t installed on this server.')
    if (version !== CODEX_VERSION) throw new CodexUnavailable(`This server has Codex ${version}, but Pageflow needs version ${CODEX_VERSION}.`)
    // Without the list the model would get tools of Codex's own, so there is no going on without it.
    const catalog = await writeCatalog(path, home, { env, cwd })
    if (this.#stopped) throw new Error('The server is stopping')

    const child = start(path, serverArgs(catalog, this.o.config), { env, cwd })
    const { promise: closed, resolve } = Promise.withResolvers<void>()
    const running: Running = { child, closed, pending: new Map() }
    this.#running = running
    const stderr = stderrTail()
    child.stderr.on('data', (d: Buffer) => stderr.add(d.toString()))
    child.stdin.on('error', () => undefined)
    child.on('error', (err) => stderr.add(err.message))
    child.on('close', (exit) => {
      this.#running = null
      this.#starting = null
      if (!this.#stopped) log.warn('Codex has ended', { exit, stderr: stderr.text() })
      for (const p of running.pending.values()) p.reject(new Error('Codex has ended'))
      for (const l of [...this.#listeners]) l.exit?.()
      resolve()
    })
    createInterface({ input: child.stdout }).on('line', (line) => this.#receive(running, line))
    try {
      await this.#send(running, 'initialize', { clientInfo: { name: 'pageflow', title: 'Pageflow', version: '1.0.0' }, capabilities: { experimentalApi: true, requestAttestation: false } }, REQUEST_MS)
    } catch (err) {
      endProcess(child)
      throw err
    }
    write(running, { method: 'initialized' })
    return running
  }

  async #send(running: Running, method: string, params: Json | undefined, timeoutMs: number): Promise<Json> {
    const id = ++this.#id
    const answer = Promise.withResolvers<unknown>()
    const timer = setTimeout(() => answer.reject(new Error(`Codex didn’t answer ${method}`)), timeoutMs)
    running.pending.set(id, answer)
    if (this.#running !== running) answer.reject(new Error('Codex has ended'))
    else write(running, { id, method, ...(params ? { params } : {}) })
    try {
      return json(await answer.promise)
    } finally {
      clearTimeout(timer)
      running.pending.delete(id)
    }
  }
  #receive(running: Running, line: string): void {
    let m: Json
    try {
      m = json(JSON.parse(line))
    } catch {
      return
    }
    const { id, method } = m
    if (typeof method !== 'string') {
      const pending = running.pending.get(Number(id))
      const error = json(m['error'])
      if (m['error']) pending?.reject(new CodexError(text(error['message']) || 'Codex reported an error', error['data']))
      else pending?.resolve(m['result'])
    } else if (id === undefined) for (const l of [...this.#listeners]) l.notify?.(method, json(m['params']))
    else void this.#answer(method, json(m['params'])).then((answer) => write(running, { id, ...answer }))
  }
  /** Codex asks us too. Only calls of our tools get what they want. */
  async #answer(method: string, params: Json): Promise<Json> {
    if (method !== 'item/tool/call') {
      this.o.log.warn('Codex asked for something it can’t have', { method })
      const result = REFUSALS[method]
      return result ? { result } : { error: { code: -32601, message: 'Not available' } }
    }
    try {
      for (const l of [...this.#listeners]) {
        const result = l.toolCall?.(params)
        if (result) return { result: await result }
      }
    } catch (err) {
      this.o.log.error('a tool call of Codex failed', { err: hideSecrets(errorText(err)) })
    }
    return { result: { contentItems: [{ type: 'inputText', text: 'This tool isn’t available.' }], success: false } }
  }
}

function write({ child }: Running, message: Json): void {
  if (child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

/** Requests without a polite way to say no get an error. */
const REFUSALS: Record<string, Json> = {
  'item/commandExecution/requestApproval': { decision: 'decline' },
  'item/fileChange/requestApproval': { decision: 'decline' },
  execCommandApproval: { decision: 'abort' },
  applyPatchApproval: { decision: 'abort' },
  'item/tool/requestUserInput': { answers: {} },
  'mcpServer/elicitation/request': { action: 'decline', content: null },
}
