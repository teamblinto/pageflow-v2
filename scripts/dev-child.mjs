/**
 * Loaded into the server by `npm run dev`. Windows has no signal that asks a process to stop, only one
 * that kills it, so the request comes as a message. The server then ends its work as it does in production.
 */
import process from 'node:process'

let asked = false
// After Ctrl+C the terminal has told the server already. A second request would cut that short.
for (const signal of ['SIGINT', 'SIGTERM']) process.prependListener(signal, () => (asked = true))
const stop = () => {
  if (!asked) process.emit('SIGTERM')
}
process.on('message', stop)
// `npm run dev` itself is gone, however that happened.
process.on('disconnect', stop)
