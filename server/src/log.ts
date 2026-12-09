/** JSON lines with secrets removed. Ported from bitz. */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }

/** Fields that are never written. */
const SECRET_KEY = /^(code|cookies?|authorization|proxy-authorization|password|passwd|set-cookie|credentials?|sid|answers)$|token$|secret$|api[-_]?key$/i
/** Tokens that travel in addresses: invites, resets, setup, share links and signed pages. */
const SECRET_URL = /(\/(?:invite|reset-password|setup|_v)\/|[?&](?:share|invite|token|code|state)=)[^/?&#\s"]+/g
export const redactUrl = (url: string): string => url.replace(SECRET_URL, '$1[redacted]')

type Fields = Record<string, unknown>
export interface Logger {
  debug(msg: string, fields?: Fields): void
  info(msg: string, fields?: Fields): void
  warn(msg: string, fields?: Fields): void
  error(msg: string, fields?: Fields): void
  child(fields: Fields): Logger
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[depth]'
  if (value instanceof Error) return { name: value.name, message: redactUrl(value.message), stack: redactUrl(value.stack?.split('\n').slice(0, 8).join('\n') ?? '') }
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? '[redacted]' : redact(v, depth + 1)]))
  if (typeof value === 'string') return redactUrl(value.length > 2000 ? `${value.slice(0, 2000)}…` : value)
  return value
}

export function createLogger(o: { level?: LogLevel; base?: Fields; write?: (line: string) => void } = {}): Logger {
  const { level = 'info', base = {}, write = (line: string) => void process.stdout.write(`${line}\n`) } = o
  const emit = (at: LogLevel) => (msg: string, fields?: Fields) => {
    if (ORDER[at] < ORDER[level]) return
    const entry = redact({ ...base, ...fields }) as Fields
    write(JSON.stringify({ t: new Date().toISOString(), level: at, msg: redactUrl(msg), ...entry }))
  }
  return { debug: emit('debug'), info: emit('info'), warn: emit('warn'), error: emit('error'), child: (fields) => createLogger({ level, base: { ...base, ...fields }, write }) }
}
export const silentLogger: Logger = createLogger({ level: 'error', write: () => undefined })
