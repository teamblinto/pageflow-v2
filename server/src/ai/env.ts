import { mkdirSync } from 'node:fs'

/**
 * Programs that talk to an AI get their environment from this list, never from ours. Ours can
 * hold API keys, cloud credentials or other addresses for the API, and each of them would
 * quietly change who pays or who reads along.
 */
const PASSED = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS']
/** Where programs look for personal settings and logins. */
const HOME = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']

export function childEnv(o: { home: string; proxyUrl: string; parent?: NodeJS.ProcessEnv; set: Record<string, string> }): Record<string, string> {
  mkdirSync(o.home, { recursive: true, mode: 0o700 })
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(o.parent ?? process.env)) if (value !== undefined && PASSED.includes(name.toUpperCase())) env[name] = value
  for (const name of HOME) env[name] = o.home
  for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY']) env[name] = env[name.toLowerCase()] = o.proxyUrl
  // Nothing goes around the proxy, not even to this machine.
  env['NO_PROXY'] = env['no_proxy'] = ''
  return { ...env, ...o.set }
}
