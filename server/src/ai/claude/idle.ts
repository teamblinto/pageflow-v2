import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { query, type Options, type Query, type SDKUserMessage, type SpawnOptions } from '@anthropic-ai/claude-agent-sdk'

const EXIT_MS = 3000

export interface IdleClaude {
  running: Query
  /** When the process is gone, for whatever reason. */
  exited: Promise<void>
  /** Resolves once the process is gone. */
  close: () => Promise<void>
}

/** A Claude Code that only answers questions of ours. The prompt never says anything, so no model runs. */
export function openClaude(o: { claudePath: string; env: Record<string, string>; cwd: string; mcpServers?: NonNullable<Options['mcpServers']> }): IdleClaude {
  mkdirSync(o.cwd, { recursive: true })
  const ended = Promise.withResolvers<void>()
  const exited = Promise.withResolvers<void>()
  let child: ChildProcess | null = null
  // eslint-disable-next-line require-yield -- it only keeps the input open
  async function* nothing(): AsyncGenerator<SDKUserMessage> {
    await ended.promise
  }
  const running = query({
    prompt: nothing(),
    options: {
      pathToClaudeCodeExecutable: o.claudePath,
      env: o.env,
      cwd: o.cwd,
      tools: [],
      mcpServers: o.mcpServers ?? {},
      strictMcpConfig: true,
      settingSources: [],
      skills: [],
      plugins: [],
      persistSession: false,
      spawnClaudeCodeProcess: ({ command, args, cwd, env: childEnv, signal }: SpawnOptions) => {
        const started = spawn(command, args, { cwd, env: childEnv, signal, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
        started.on('error', () => started.pid === undefined && exited.resolve())
        started.on('close', () => exited.resolve())
        child = started
        return started
      },
    },
  })
  return {
    running,
    exited: exited.promise,
    async close() {
      ended.resolve()
      running.close()
      if (!child) return
      const killer = setTimeout(() => child?.kill('SIGKILL'), EXIT_MS)
      await exited.promise
      clearTimeout(killer)
    },
  }
}
