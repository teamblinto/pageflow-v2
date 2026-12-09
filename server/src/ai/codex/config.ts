import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { run } from '../cli'

/**
 * The only version we start. What keeps Codex away from a shell and files is partly
 * undocumented, so a new version needs a run of codex.test.ts with it first.
 */
export const CODEX_VERSION = '0.175.0'

const OFF = ['shell_tool', 'unified_exec', 'view_image', 'goals', 'apps', 'plugins', 'remote_plugin', 'hooks', 'multi_agent', 'image_generation', 'browser_use', 'computer_use', 'in_app_browser', 'sleep_tool', 'tool_suggest', 'shell_snapshot', 'code_mode_host', 'skill_mcp_dependency_install', 'workspace_dependencies', 'daemon_auto_start', 'daemon_updates']
const CONFIG = [
  // OpenAI would open the pages, past our rules for addresses.
  'web_search="disabled"',
  'approval_policy="never"',
  'sandbox_mode="read-only"',
  // No AGENTS.md of a folder above ours.
  'project_doc_max_bytes=0',
  // The login stays in our folder and out of the computer's keychain.
  'cli_auth_credentials_store="file"',
  'forced_login_method="chatgpt"',
  'check_for_update_on_startup=false',
  'analytics.enabled=false',
  'feedback.enabled=false',
]
const settings = (config: readonly string[]) => config.flatMap((c) => ['-c', c])

export const serverArgs = (catalog: string, extra: readonly string[] = []) => ['app-server', '--listen', 'stdio://', ...OFF.flatMap((f) => ['--disable', f]), ...settings([...CONFIG, `model_catalog_json=${JSON.stringify(catalog)}`, ...extra])]

/**
 * OpenAI's list of models says which built-in tools each one gets, whatever is turned off above:
 * a JavaScript runtime with all other tools inside it, sub-agents, patches. This takes them out.
 */
export function lockCatalog(raw: unknown): { models: Record<string, unknown>[] } {
  const models = typeof raw === 'object' && raw !== null && 'models' in raw ? raw.models : null
  if (!Array.isArray(models) || !models.length) throw new Error('Codex has no list of models')
  return {
    models: models.map((m: unknown) => {
      if (typeof m !== 'object' || m === null || !('slug' in m)) throw new Error('Codex’s list of models has changed')
      return { ...m, tool_mode: 'direct', multi_agent_version: null, apply_patch_tool_type: null, experimental_supported_tools: [], supports_search_tool: false, node_repl_disabled: true }
    }),
  }
}

/** Writes the list for a server about to start. Signed in it is the account's own, otherwise the one in the program. */
export async function writeCatalog(path: string, home: string, o: { env: Record<string, string>; cwd: string }): Promise<string> {
  let problem = ''
  for (const bundled of [[], ['--bundled']]) {
    const { code, stdout, stderr } = await run(path, ['debug', 'models', ...bundled, ...settings(CONFIG)], { ...o, timeoutMs: 60_000, maxOutput: 16 * 1024 * 1024 })
    try {
      if (code !== 0) throw new Error(stderr.slice(0, 300))
      const file = join(home, 'pageflow-models.json')
      writeFileSync(`${file}.new`, JSON.stringify(lockCatalog(JSON.parse(stdout))), { mode: 0o600 })
      renameSync(`${file}.new`, file)
      return file
    } catch (err) {
      problem = String(err)
    }
  }
  throw new Error(`The models of Codex couldn’t be read: ${problem}`)
}
