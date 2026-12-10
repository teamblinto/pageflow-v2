import { join } from 'node:path'
import type { Mailer, Services } from '../services'
import { Inbox } from './inbox'
import { createSmtp } from './smtp'

type Mail = Parameters<Mailer['send']>[0]

/** Sends without making anyone wait, and never fails the caller. `kind` is logged; addresses and links aren't. */
export function sendSoon(s: Services, kind: string, mail: Mail): void {
  void Promise.resolve()
    .then(() => s.mailer.send(mail))
    .catch((err: unknown) => s.log.error('an email wasn’t sent', { kind, err }))
}

/** SMTP when it is configured. Otherwise emails stay on this machine, in an inbox a browser can open. */
export function createMailer(s: Services): Mailer {
  const { config, lifecycle, log } = s
  let deliver: Mailer['send']
  if (config.mail.kind === 'smtp') deliver = createSmtp(config.mail, config.app.origin)
  else {
    const inbox = new Inbox({ dir: join(config.dataDir, 'inbox'), host: config.mail.host, port: config.mail.port, log })
    lifecycle.onStart('email inbox', () => inbox.start())
    lifecycle.onStop('email inbox', () => inbox.stop())
    deliver = (mail) => inbox.save(mail)
  }
  const sending = new Set<Promise<void>>()
  // A restart right after an invite shouldn't lose its email.
  lifecycle.onStop('emails being sent', async () => void (await Promise.allSettled(sending)))
  return {
    async send(mail) {
      const job = deliver(mail)
      sending.add(job)
      try {
        await job
      } finally {
        sending.delete(job)
      }
    },
  }
}
