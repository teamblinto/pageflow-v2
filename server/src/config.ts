import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { LogLevel } from './log'

/** One of the three separate origins. */
export interface Site {
  /** `https://pageflow.example.com`, without a trailing slash. */
  origin: string
  /** Host header, with the port when it isn't the default one. */
  host: string
}

export interface Config {
  production: boolean
  /** The app: the only origin with a session. */
  app: Site
  /** Public pages. No cookies, no private pages. */
  public: Site
  /** Private pages and previews: signed addresses in a sandbox, no session. */
  private: Site
  port: number
  host: string
  /** Database, files, snapshots. Backed up. */
  dataDir: string
  /** AI and Figma logins and the signing key. Never backed up, never readable by an agent. */
  homeDir: string
  dbPath: string
  snapshotsDir: string
  /** Built web app. Null in development, where Vite serves it. */
  webDir: string | null
  /** Sample templates that ship with the app. */
  samplesDir: string
  /** Socket peer whose X-Forwarded-For counts (Caddy). */
  trustedProxy: string | null
  version: string
  cookieName: string
  secureCookies: boolean
  logLevel: LogLevel
  diskMinFreeBytes: number
  google: { clientId: string; clientSecret: string } | null
  /** An app that Figma has approved. Without one, members bring their own or Pageflow tries to register itself. */
  figma: { clientId: string; clientSecret: string } | null
  mail:
    | { kind: 'inbox'; port: number; host: string }
    | { kind: 'smtp'; host: string; port: number; secure: boolean; user: string | null; password: string | null; from: string }
  /** Where Chromium runs. Without an address the server starts the renderer as its own child process. */
  renderer: { url: string | null; token: string | null; chromiumPath: string | null }
  ai: {
    maxRuns: number
    /** Null: the CLI that ships with the Agent SDK. */
    claudePath: string | null
    claudeConfigDir: string
    codex: boolean
    codexPath: string | null
    codexHome: string
    egressPort: number
  }
  /** Multiplies every rate limit. Only tests change it. */
  rateLimitScale: number
}

const LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error']
const root = resolve(import.meta.dirname, '../..')

function int(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const value = env[name]?.trim()
  if (!value) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number, got “${value}”.`)
  return n
}

function site(env: NodeJS.ProcessEnv, name: string, fallback: string | null): Site {
  const value = env[name]?.trim() || fallback
  if (!value) throw new Error(`${name} is required in production, for example https://pageflow.example.com.`)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${name} isn’t a full address: “${value}”.`)
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username) throw new Error(`${name} must be only a scheme and a host, like https://pageflow.example.com.`)
  // Browsers treat *.localhost as secure. Anywhere else, plain HTTP would expose sessions.
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && /(^|\.)localhost$/.test(url.hostname))) throw new Error(`${name} must use https, or http on a .localhost name.`)
  return { origin: url.origin, host: url.host }
}

/** Secrets come from a file, so they are in no environment, image or process list. */
function secret(env: NodeJS.ProcessEnv, name: string): string | null {
  if (env[name]) throw new Error(`Put ${name} in a file and set ${name}_FILE to its path.`)
  const file = env[`${name}_FILE`]?.trim()
  // Docker creates a folder when the file is missing. That means “not set”.
  return (file && existsSync(file) && statSync(file).isFile() && readFileSync(file, 'utf8').trim()) || null
}

function mail(env: NodeJS.ProcessEnv): Config['mail'] {
  const host = env['PAGEFLOW_SMTP_HOST']?.trim()
  if (!host) return { kind: 'inbox', port: int(env, 'PAGEFLOW_INBOX_PORT', 4325), host: env['PAGEFLOW_INBOX_HOST']?.trim() || '127.0.0.1' }
  const port = int(env, 'PAGEFLOW_SMTP_PORT', 587)
  const from = env['PAGEFLOW_MAIL_FROM']?.trim()
  if (!from) throw new Error('PAGEFLOW_MAIL_FROM is required with PAGEFLOW_SMTP_HOST, for example “Pageflow <hello@example.com>”.')
  return { kind: 'smtp', host, port, secure: port === 465, user: env['PAGEFLOW_SMTP_USER']?.trim() || null, password: secret(env, 'PAGEFLOW_SMTP_PASSWORD'), from }
}

function oauthClient(env: NodeJS.ProcessEnv, name: 'GOOGLE' | 'FIGMA', what: string): { clientId: string; clientSecret: string } | null {
  const clientId = env[`PAGEFLOW_${name}_CLIENT_ID`]?.trim()
  const clientSecret = secret(env, `PAGEFLOW_${name}_CLIENT_SECRET`)
  if (!clientId && !clientSecret) return null
  if (!clientId || !clientSecret) throw new Error(`${what} needs both PAGEFLOW_${name}_CLIENT_ID and PAGEFLOW_${name}_CLIENT_SECRET_FILE.`)
  return { clientId, clientSecret }
}

/** Reads the environment. Development needs no settings at all. Throws with a message a person can act on. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env['NODE_ENV'] === 'production'
  const local = (address: string) => (production ? null : address)
  const path = (name: string, fallback: string) => resolve(root, env[name]?.trim() || fallback)
  const port = int(env, 'PAGEFLOW_PORT', 4310)
  const app = site(env, 'PAGEFLOW_APP_URL', local('http://pageflow.localhost:4300'))
  const pub = site(env, 'PAGEFLOW_PUBLIC_URL', local(`http://preview.localhost:${port}`))
  const priv = site(env, 'PAGEFLOW_PRIVATE_URL', local(`http://pf.localhost:${port}`))
  if (new Set([app.host, pub.host, priv.host]).size < 3) throw new Error('The app, public pages and private pages need three different hosts.')
  const secure = app.origin.startsWith('https:')
  const logLevel = (env['PAGEFLOW_LOG_LEVEL']?.trim() || 'info') as LogLevel
  if (!LEVELS.includes(logLevel)) throw new Error(`PAGEFLOW_LOG_LEVEL must be one of ${LEVELS.join(', ')}.`)
  const dataDir = path('PAGEFLOW_DATA_DIR', '.pageflow/data')
  const homeDir = path('PAGEFLOW_HOME_DIR', '.pageflow/home')
  return {
    production,
    app,
    public: pub,
    private: priv,
    port,
    host: env['PAGEFLOW_HOST']?.trim() || '127.0.0.1',
    dataDir,
    homeDir,
    dbPath: join(dataDir, 'pageflow.db'),
    snapshotsDir: join(dataDir, 'snapshots'),
    webDir: env['PAGEFLOW_WEB_DIR'] ? path('PAGEFLOW_WEB_DIR', '') : null,
    samplesDir: path('PAGEFLOW_SAMPLES_DIR', 'shared/templates'),
    trustedProxy: env['PAGEFLOW_TRUSTED_PROXY']?.trim() || null,
    version: env['PAGEFLOW_VERSION']?.trim() || 'dev',
    cookieName: secure ? '__Host-pageflow' : 'pageflow',
    secureCookies: secure,
    logLevel,
    diskMinFreeBytes: int(env, 'PAGEFLOW_DISK_MIN_FREE_MB', 1024) * 1024 * 1024,
    google: oauthClient(env, 'GOOGLE', 'Google sign-in'),
    figma: oauthClient(env, 'FIGMA', 'The Figma connection'),
    mail: mail(env),
    renderer: { url: env['PAGEFLOW_RENDERER_URL']?.trim() || null, token: secret(env, 'PAGEFLOW_RENDERER_TOKEN'), chromiumPath: env['PAGEFLOW_CHROMIUM_PATH']?.trim() || null },
    ai: {
      maxRuns: Math.max(1, int(env, 'PAGEFLOW_MAX_RUNS', 3)),
      claudePath: env['PAGEFLOW_CLAUDE_PATH']?.trim() || null,
      claudeConfigDir: join(homeDir, 'claude'),
      codex: env['PAGEFLOW_CODEX'] === 'on',
      codexPath: env['PAGEFLOW_CODEX_PATH']?.trim() || null,
      codexHome: join(homeDir, 'codex'),
      egressPort: int(env, 'PAGEFLOW_EGRESS_PORT', 0),
    },
    rateLimitScale: production ? 1 : Math.max(1, int(env, 'PAGEFLOW_RATE_LIMIT_SCALE', 1)),
  }
}
