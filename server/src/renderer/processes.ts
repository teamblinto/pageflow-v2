import { execFile, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'

/** The only variables the renderer and Chromium get from this process. No settings, secrets or home folder. */
const ALLOWED = process.platform === 'win32' ? ['SystemRoot', 'SystemDrive', 'windir', 'TEMP', 'TMP', 'PATH', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'] : ['PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'FONTCONFIG_FILE', 'FONTCONFIG_PATH']
export const bareEnv = (env: NodeJS.ProcessEnv = process.env): Record<string, string> => Object.fromEntries(ALLOWED.flatMap((name) => (env[name] ? [[name, env[name]]] : [])))

const ended = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null
/** Resolves to false when the process is still there after `ms`. */
export function waitForExit(child: ChildProcess, ms: number): Promise<boolean> {
  if (ended(child)) return Promise.resolve(true)
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      child.off('exit', done)
      resolve(ended(child))
    }
    const timer = setTimeout(done, ms)
    child.once('exit', done)
  })
}

/** Ends a process and everything it started. Windows doesn't do the second part by itself. */
export async function killTree(child: ChildProcess): Promise<void> {
  const { pid } = child
  if (pid === undefined || ended(child)) return
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve())
    })
  }
  if (!ended(child)) child.kill('SIGKILL')
  await waitForExit(child, 5000)
}
