import { start } from './boot'
import { errorText } from './util'

try {
  const running = await start()
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void running.stop(signal).then(() => process.exit(0)))
} catch (e) {
  // A bad setting or a busy port is something to read, not a stack trace.
  console.error(`Pageflow couldn’t start: ${errorText(e)}`)
  process.exit(1)
}
