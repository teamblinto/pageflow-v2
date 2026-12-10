import { setTimeout as sleep } from 'node:timers/promises'
import { createTransport } from 'nodemailer'
import type { Config } from '../config'
import type { Mailer } from '../services'

type SmtpConfig = Extract<Config['mail'], { kind: 'smtp' }>
/** The part of nodemailer used here. Tests pass another one. */
export interface Transport {
  sendMail: (mail: { from: string; to: { name: string; address: string }; subject: string; text: string; html: string; headers: Record<string, string> }) => Promise<unknown>
}

function transport(mail: SmtpConfig, origin: string): Transport {
  return createTransport({
    host: mail.host,
    port: mail.port,
    secure: mail.secure,
    // Port 465 is encrypted from the start. Everywhere else, no STARTTLS means no email: it carries a sign-in link.
    requireTLS: !mail.secure,
    name: new URL(origin).hostname,
    ...(mail.user ? { auth: { user: mail.user, pass: mail.password ?? '' } } : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  })
}

/** A refused login or a 5xx answer is final. Anything else may be a hiccup. */
function isFinal(e: unknown): boolean {
  const { responseCode, code } = e as { responseCode?: number; code?: string }
  return code === 'EAUTH' || (responseCode ?? 0) >= 500
}

export function createSmtp(config: SmtpConfig, origin: string, o: { transport?: Transport; retryMs?: number } = {}): Mailer['send'] {
  const smtp = o.transport ?? transport(config, origin)
  return async ({ to, subject, text, html }) => {
    const send = () => smtp.sendMail({ from: config.from, to: { name: '', address: to }, subject, text, html, headers: { 'Auto-Submitted': 'auto-generated' } })
    try {
      await send()
    } catch (e) {
      if (isFinal(e)) throw e
      await sleep(o.retryMs ?? 2000)
      await send()
    }
  }
}
