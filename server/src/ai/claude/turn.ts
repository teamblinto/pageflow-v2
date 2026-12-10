import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { query, type SDKUserMessage, type SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import type { LimitWindow } from '@pageflow/shared'
import type { Logger } from '../../log'
import { errorText } from '../../util'
import type { ProviderTurn, TurnInput, TurnOutcome } from '../contract'
import { stderrTail } from '../secrets'
import { ClaudeMapper } from './mapper'
import { expectedTools, turnOptions } from './options'

/** Runs one turn in a `claude` process of its own. */
export function startClaudeTurn(input: TurnInput, o: { claudePath: string; env: () => Promise<Record<string, string>>; log: Logger; onLimits?: (windows: LimitWindow[]) => void }): ProviderTurn {
  const abort = new AbortController()
  const ended = Promise.withResolvers<void>()
  let running: ReturnType<typeof query> | null = null
  let child: ChildProcessWithoutNullStreams | null = null
  const exited = Promise.withResolvers<void>()
  let interrupted = false
  const stderr = stderrTail()

  // The input stays open until there is a result. Closing it earlier would make interrupting impossible.
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    yield { type: 'user', message: { role: 'user', content: input.prompt }, parent_tool_use_id: null }
    await ended.promise
  }
  const stopNow = () => {
    abort.abort()
    child?.kill('SIGKILL')
  }
  /** We start the process ourselves because the SDK doesn't say when it is really gone. */
  function startProcess({ command, args, cwd, env, signal }: SpawnOptions): ChildProcessWithoutNullStreams {
    child = spawn(command, args, { cwd, env, signal, stdio: 'pipe', windowsHide: true })
    child.stderr.on('data', (d: Buffer) => stderr.add(d.toString()))
    child.on('error', (err) => {
      stderr.add(err.message)
      if (child?.pid === undefined) exited.resolve()
    })
    child.on('close', () => exited.resolve())
    return child
  }
  async function play(): Promise<TurnOutcome> {
    const mapper = new ClaudeMapper(expectedTools(input), input.onEvent, o.onLimits)
    let thrown = ''
    try {
      const env = await o.env()
      if (interrupted) return { status: 'interrupted' }
      running = query({ prompt: prompt(), options: { ...turnOptions(input, { claudePath: o.claudePath, env }), abortController: abort, spawnClaudeCodeProcess: startProcess } })
      for await (const message of running) {
        mapper.push(message)
        if (mapper.refused) {
          o.log.error('a Claude turn was refused', { reason: mapper.refused.message })
          stopNow()
          break
        }
        if (mapper.finished) ended.resolve()
      }
    } catch (err) {
      // After a failed result the SDK throws too. The result says more.
      thrown = mapper.finished ? '' : errorText(err)
    } finally {
      ended.resolve()
      running?.close()
      // It still writes the session down, and the next turn needs that.
      if (child) await exited.promise
    }
    return mapper.outcome({ interrupted, thrown, stderr: stderr.text() })
  }

  return {
    done: play(),
    async interrupt() {
      interrupted = true
      await running?.interrupt()
      ended.resolve()
    },
    kill() {
      interrupted = true
      ended.resolve()
      stopNow()
    },
  }
}
