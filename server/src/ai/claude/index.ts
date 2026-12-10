import { mkdirSync } from 'node:fs'
import { readdir, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AiConnection } from '@pageflow/shared'
import type { EgressProxy } from '../../egress'
import type { Core } from '../../services'
import { runsDir, type CliProvider } from '../cleanup'
import { Catalog, MAX_AGE_MS, MIN_AGE_MS } from '../catalog'
import { ConnectionState } from '../connection'
import type { ProviderTurn, TurnInput } from '../contract'
import { askClaude } from './account'
import { ClaudeAuth } from './auth'
import { bundledClaude } from './cli'
import { FALLBACK } from './options'
import { startClaudeTurn } from './turn'

const HOSTS = ['anthropic.com', 'claude.ai', 'claude.com']
const TRY_MS = 90_000
/** The CLI cuts longer folder names here and adds a hash. */
const MAX_SLUG = 200

/** Claude through Claude Code, paid by the owner's subscription. */
export function createClaude(s: Core, proxy: EgressProxy): CliProvider {
  const { config, log } = s
  const { claudeConfigDir: configDir } = config.ai
  const path = config.ai.claudePath ?? bundledClaude() ?? 'claude'
  const state = new ConnectionState('claude', s, 'Claude')
  mkdirSync(configDir, { recursive: true, mode: 0o700 })

  const turn = (input: TurnInput): ProviderTurn => startClaudeTurn(input, { claudePath: path, env: () => auth.env(), log, onLimits: (windows) => catalog.observe(windows) })
  const auth: ClaudeAuth = new ClaudeAuth({
    path,
    configDir,
    homeDir: config.homeDir,
    proxyUrl: () => proxy.urlFor('claude', HOSTS),
    state,
    log,
    async tryOut(cwd) {
      const test = turn({ prompt: 'Reply with OK.', system: 'Reply with OK.', tools: [], webSearch: false, model: 'claude-sonnet', effort: null, fast: false, maxTurns: 1, cwd, resumeSessionId: null, onEvent: () => undefined })
      const timer = setTimeout(() => test.kill(), TRY_MS)
      const outcome = await test.done
      clearTimeout(timer)
      // A token whose plan is used up for now is still a good token.
      return outcome.status === 'done' || (outcome.status === 'failed' && (outcome.error.code === 'limit' || outcome.error.code === 'model_limit')) ? null : outcome.status === 'failed' ? outcome.error.message : 'no answer'
    },
  })
  const stopping = new AbortController()
  const catalog: Catalog = new Catalog('claude', s, {
    connection: () => state.get(),
    ask: async () => askClaude({ claudePath: path, env: await auth.env(), cwd: join(config.homeDir, 'claude-work'), signal: stopping.signal }),
    fallback: FALLBACK,
  })
  const discovered = (connection: AiConnection) => {
    void catalog.discover(0)
    return connection
  }

  return {
    id: 'claude',
    name: 'Claude',
    models: () => catalog.models(),
    limits: () => catalog.limits(),
    discover: (maxAgeMs) => catalog.discover(maxAgeMs),
    connection: () => state.get(),
    refresh: async () => discovered(state.observe(await auth.login())),
    startTurn(input) {
      const started = turn(input)
      const done = started.done.then((outcome) => {
        if (outcome.status === 'failed') {
          if (outcome.error.code === 'limit') state.limit(outcome.error.resetsAt ?? catalog.fullUntil())
          if (outcome.error.code === 'signed_out' || outcome.error.code === 'wrong_billing') state.expire()
        }
        void catalog.discover(outcome.status === 'failed' ? MIN_AGE_MS : MAX_AGE_MS)
        return outcome
      })
      return { ...started, done }
    },
    signOut: () => auth.signOut(),
    deleteSessions: ({ threadIds }) => deleteClaudeSessions(configDir, runsDir(config.homeDir), threadIds),
    claude: { start: () => auth.start(), complete: async (code) => discovered(await auth.complete(code)), saveToken: async (token) => discovered(await auth.saveToken(token)) },
    stop: async () => {
      auth.cancel()
      state.stop()
      stopping.abort()
      await catalog.idle()
    },
  }
}

/** The CLI keeps the transcripts of a folder in one that is named after it. Other folders aren't ours to judge. */
export async function deleteClaudeSessions(configDir: string, runs: string, threadIds: readonly string[]): Promise<void> {
  const slug = (path: string) => path.replace(/[^A-Za-z0-9]/g, '-').slice(0, MAX_SLUG)
  // It names them by the real path, without links.
  const root = await realpath(runs).catch(() => runs)
  const keep = new Set(threadIds.map((id) => slug(join(root, id))))
  const projects = join(configDir, 'projects')
  const names = await readdir(projects).catch(() => [])
  for (const name of names) if (name.startsWith(slug(join(root, 'th_'))) && !keep.has(name.slice(0, MAX_SLUG))) await rm(join(projects, name), { recursive: true, force: true, maxRetries: 3 })
}
