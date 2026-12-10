import { createSdkMcpServer, type Options } from '@anthropic-ai/claude-agent-sdk'
import type { KnownModel, TurnInput } from '../contract'

/** The name of our tools' server, as the model sees it. */
export const SERVER = 'pageflow'
const toolName = (name: string) => `mcp__${SERVER}__${name}`
/** Everything a turn may offer the model. */
export const expectedTools = (input: Pick<TurnInput, 'tools' | 'webSearch'>) => [...input.tools.map((t) => toolName(t.name)), ...(input.webSearch ? ['WebSearch'] : [])]

/** Offered until the account has said what it has. The CLI's short names follow Anthropic's current models. */
const ALIASES: Record<string, string> = { 'claude-opus': 'opus', 'claude-sonnet': 'sonnet' }
const unknown = { provider: 'claude', efforts: [], defaultEffort: null, fastMode: false, more: false }
export const FALLBACK: KnownModel[] = [
  { ...unknown, id: 'claude-opus', isDefault: true, label: 'Claude Opus', description: 'Best for writing and bigger changes' },
  { ...unknown, id: 'claude-sonnet', isDefault: false, label: 'Claude Sonnet', description: 'Faster, for small edits' },
]

/** For all `claude` processes. */
export const CLAUDE_ENV = {
  DISABLE_AUTOUPDATER: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
  CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1',
  CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1',
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  CLAUDE_CODE_DISABLE_CRON: '1',
  // Reports a missing login as a result instead of only ending.
  CLAUDE_CODE_STARTUP_FAILURE_RESULTS: '1',
  CLAUDE_AGENT_SDK_CLIENT_APP: 'pageflow/1',
}

/** For signing in. The server has no browser, and on a computer the member's is the right one. */
export const NO_BROWSER = { BROWSER: process.platform === 'win32' ? 'none' : 'true' }

/**
 * Claude Code reduced to a model with our tools. `tools` decides what exists: without it the
 * model would have a shell and files. `canUseTool` denies whatever still gets through.
 */
export function turnOptions(input: Omit<TurnInput, 'prompt' | 'onEvent'>, o: { claudePath: string; env: Record<string, string> }): Options {
  const expected = expectedTools(input)
  return {
    pathToClaudeCodeExecutable: o.claudePath,
    env: o.env,
    cwd: input.cwd,
    model: ALIASES[input.model] ?? input.model,
    // The levels are the CLI's own, see `claudeModels`.
    ...(input.effort ? { effort: input.effort as NonNullable<Options['effort']> } : {}),
    ...(input.fast ? { settings: { fastMode: true } } : {}),
    maxTurns: input.maxTurns,
    systemPrompt: input.system,
    tools: input.webSearch ? ['WebSearch'] : [],
    mcpServers: {
      [SERVER]: createSdkMcpServer({
        name: SERVER,
        version: '1.0.0',
        alwaysLoad: true,
        tools: input.tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.shape,
          annotations: { readOnlyHint: t.readOnly, openWorldHint: false },
          handler: (args: unknown) => t.call(args),
        })),
      }),
    },
    strictMcpConfig: true,
    settingSources: [],
    skills: [],
    plugins: [],
    permissionMode: 'default',
    canUseTool: (name, args) => Promise.resolve(expected.includes(name) ? { behavior: 'allow', updatedInput: args } : { behavior: 'deny', message: `${name} isn’t available here.` }),
    // A message is text. Otherwise “@notes.txt” would read a file and “/clear” would run a command.
    verbatimPrompts: true,
    includePartialMessages: true,
    persistSession: true,
    ...(input.resumeSessionId ? { resume: input.resumeSessionId } : {}),
  }
}
