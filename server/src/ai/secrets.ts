const MAX_STDERR = 4000

/** For text from a command line program that goes into logs or the run's events. */
export const hideSecrets = (text: string): string =>
  text
    .replace(/\b[a-z][a-z\d+.-]{0,20}:\/\/\S+/gi, '[link]')
    .replace(/\bsk-[\w-]{8,}|\beyJ[\w-]{8,}(?:\.[\w-]+)*|\brt[._][\w.-]{16,}/g, '[token]')
    .replace(/\b(bearer|basic)\s+[\w.~+/=-]{8,}/gi, '$1 [token]')
    .replace(/((?:token|secret|password|api[-_]?key|authorization|cookie)\\?["']?\s*[:=]\s*\\?["']?)[^\s"',}\\]{8,}/gi, '$1[token]')

/** The end of what a program writes to stderr, without secrets. */
export function stderrTail(): { add: (chunk: string) => void; text: () => string } {
  let raw = ''
  let cut = false
  return {
    add(chunk) {
      raw += chunk
      if (raw.length <= MAX_STDERR) return
      raw = raw.slice(-MAX_STDERR)
      cut = true
    },
    // A token that lost its beginning can't be recognised, so a cut word goes away as a whole.
    text: () => hideSecrets(cut ? raw.replace(/^\S*/, '') : raw).trim(),
  }
}
