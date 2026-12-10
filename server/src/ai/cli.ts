import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'

/** A `.js` path runs with Node, as the Agent SDK does it. */
export function start(path: string, args: string[], o: { env: Record<string, string>; cwd: string }): ChildProcessWithoutNullStreams {
  const script = /\.m?js$/.test(path)
  return spawn(script ? process.execPath : path, script ? [path, ...args] : args, { ...o, stdio: 'pipe', windowsHide: true })
}

export interface CliResult {
  /** Null when it didn't start or was ended by us. */
  code: number | null
  stdout: string
  stderr: string
}
const MAX_OUTPUT = 256 * 1024

/** Runs a short command to its end. Never rejects. */
export function run(path: string, args: string[], o: { env: Record<string, string>; cwd: string; timeoutMs?: number; maxOutput?: number }): Promise<CliResult> {
  return new Promise((resolve) => {
    const out = { stdout: '', stderr: '' }
    const child = start(path, args, { env: o.env, cwd: o.cwd })
    const timer = setTimeout(() => child.kill('SIGKILL'), o.timeoutMs ?? 30_000)
    const end = (code: number | null) => {
      clearTimeout(timer)
      resolve({ code, ...out })
    }
    for (const name of ['stdout', 'stderr'] as const) child[name].on('data', (d: Buffer) => void (out[name] = (out[name] + d.toString()).slice(0, o.maxOutput ?? MAX_OUTPUT)))
    child.stdin.on('error', () => undefined)
    child.stdin.end()
    child.on('error', (err) => {
      out.stderr ||= err.message
      end(null)
    })
    child.on('close', end)
  })
}

/** Asks a program to end. On Windows that includes the programs it started, because an installed CLI can be a launcher. */
export function endProcess(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill())
  else child.kill()
}
