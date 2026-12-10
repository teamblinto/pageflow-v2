import type { McpServerStatus, Query } from '@anthropic-ai/claude-agent-sdk'
import { openClaude } from '../ai/claude/idle'
import { json, list, text, type Json } from '../ai/json'
import { MINUTE } from '../util'

/** All that the AI can reach. Claude Code passes on any name, and Figma has many tools that write, so this list decides. */
const TOOLS = ['get_design_context', 'get_metadata', 'get_screenshot', 'get_variable_defs'] as const
export type FigmaTool = (typeof TOOLS)[number]

const SERVER = 'figma'
export const CALL_MS = MINUTE
/** For everything that isn't a call of a tool. Connecting may take Claude Code 30 seconds. */
const ANSWER_MS = 45_000
const LOOK_MS = 200
const RAW_RESULT = 'mcp_call_result_not_for_model_v1'

/** The SDK has these for apps around Claude Code, but its types leave them out. An update can take them away, so `openFigma` looks first. */
interface Hidden {
  mcpAuthenticate: (server: string) => Promise<unknown>
  mcpSubmitOAuthCallbackUrl: (server: string, address: string) => Promise<unknown>
  mcpClearAuth: (server: string) => Promise<unknown>
  request: (request: { subtype: 'mcp_call' } & Json) => Promise<unknown>
}
const HIDDEN = ['mcpAuthenticate', 'mcpSubmitOAuthCallbackUrl', 'mcpClearAuth', 'request'] as const

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  const late = Promise.withResolvers<never>()
  const timer = setTimeout(() => late.reject(new Error('Claude Code didn’t answer in time')), ms)
  return Promise.race([work, late.promise]).finally(() => clearTimeout(timer))
}

export type FigmaProcess = Awaited<ReturnType<typeof openFigma>>

/**
 * A Claude Code that is connected to Figma and to nothing else. It has no model and no Claude
 * login. It signs in to Figma, keeps that login in its own folder and renews it; we never see a
 * token. Errors can repeat what Figma wrote, so they mustn't be logged or shown.
 */
export async function openFigma(o: { claudePath: string; env: Record<string, string>; cwd: string; url: string }) {
  const { running, exited, close } = openClaude({ ...o, mcpServers: { [SERVER]: { type: 'http', url: o.url, timeout: CALL_MS } } })
  const hidden = running as Query & Hidden
  try {
    const { capabilities } = json(await within(ANSWER_MS, running.initializationResult()))
    if (!HIDDEN.every((name) => typeof hidden[name] === 'function') || !list(capabilities).includes(RAW_RESULT)) throw new Error('This version of Claude Code can’t be used for Figma')
  } catch (e) {
    await close()
    throw e
  }

  async function look(): Promise<McpServerStatus> {
    for (const end = Date.now() + ANSWER_MS; ; ) {
      const [figma, ...others] = await within(ANSWER_MS, running.mcpServerStatus())
      if (figma?.name !== SERVER || others.length) throw new Error('Claude Code has an unexpected MCP server')
      if (figma.status !== 'pending' || Date.now() > end) return figma
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS))
    }
  }
  async function send(name: string, args: Json): Promise<{ content: Json[]; isError: boolean }> {
    const answer = json(await within(CALL_MS + 5000, hidden.request({ subtype: 'mcp_call', tool: `mcp__${SERVER}__${name}`, arguments: args, result_not_for_model: true, soft_error_result: true })))
    const { content, isError } = json(answer['response'])
    return { content: list(content).map(json), isError: isError === true }
  }

  return {
    exited,
    close,
    look,
    /** Connects again. Also helps after a moment in which Figma was away. Says why not when Figma can't be reached. */
    async reconnect(): Promise<McpServerStatus & { unreachable?: boolean }> {
      const problem = await within(ANSWER_MS, running.reconnectMcpServer(SERVER)).then(() => '', (e: unknown) => (e instanceof Error ? e.message : 'unknown'))
      const now = await look()
      return { ...now, unreachable: now.status !== 'connected' && !problem.includes('needs-auth') }
    },
    /** The address of Figma's sign-in page. Claude Code waits 5 minutes for the way back. */
    signIn: async () => text(json(await within(ANSWER_MS, hidden.mcpAuthenticate(SERVER)))['authUrl']),
    /** The address the browser was sent to, when that was on another computer. Resolves once Claude Code has the login. */
    submit: async (address: string) => void (await within(ANSWER_MS, hidden.mcpSubmitOAuthCallbackUrl(SERVER, address))),
    /** Revokes the login at Figma and forgets it. */
    signOut: async () => void (await within(ANSWER_MS, hidden.mcpClearAuth(SERVER))),
    /** Whose login it is. The AI can't ask for this. */
    whoami: () => send('whoami', {}),
    call(tool: FigmaTool, args: Json) {
      if (!TOOLS.includes(tool)) throw new Error('This Figma tool isn’t allowed')
      return send(tool, args)
    },
  }
}
