import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { Config } from '../../config'

const require = createRequire(import.meta.url)

/** The CLI that comes with the Agent SDK for this platform. One version number pins both. */
export function bundledClaude(): string | null {
  const name = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`
  // Alpine has the other C library. Both packages can be installed.
  const header = process.platform === 'linux' ? (process.report.getReport() as { header?: { glibcVersionRuntime?: string } }).header : { glibcVersionRuntime: 'n/a' }
  const packages = header?.glibcVersionRuntime ? [name, `${name}-musl`] : [`${name}-musl`, name]
  const fromSdk = createRequire(join(dirname(require.resolve('@anthropic-ai/claude-agent-sdk')), 'package.json'))
  for (const pkg of packages) {
    try {
      const path = join(dirname(fromSdk.resolve(`${pkg}/package.json`)), process.platform === 'win32' ? 'claude.exe' : 'claude')
      if (existsSync(path)) return path
    } catch {
      // Not installed for this platform.
    }
  }
  return null
}

export const claudePath = (config: Config): string => config.ai.claudePath ?? bundledClaude() ?? 'claude'
