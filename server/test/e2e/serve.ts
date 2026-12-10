import { start } from '../../src/boot'
import { createFakeProvider } from '../fakeProvider'
import { model } from './model'

/** The real server with an AI that follows a script. The browser tests start it, stop it and start it again. */
const running = await start(undefined, { providers: [createFakeProvider({ script: model })] })
process.send?.({ setupLink: running.services.auth.setupLink() })
process.once('message', () => void running.stop('test').then(() => process.exit(0)))
// The tests are gone.
process.once('disconnect', () => process.exit(1))
