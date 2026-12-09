export interface EmailContent {
  subject: string
  text: string
  html: string
}

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c]!)

/** Plain text and the same thing as simple HTML. Nothing is loaded from elsewhere. */
function compose(o: { subject: string; lines: string[]; action: string; url: string; foot: string }): EmailContent {
  const p = (text: string, style = '') => `<p style="margin:0 0 16px;${style}">${escapeHtml(text)}</p>`
  return {
    subject: o.subject,
    text: [...o.lines, `${o.action}:\n${o.url}`, o.foot].join('\n\n') + '\n',
    html: [
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
      `<title>${escapeHtml(o.subject)}</title></head>`,
      '<body style="margin:0;padding:32px 16px;background:#fff;color:#1c1b19;font:16px/1.5 system-ui,-apple-system,\'Segoe UI\',sans-serif">',
      '<div style="max-width:480px;margin:0 auto">',
      ...o.lines.map((line) => p(line)),
      `<p style="margin:24px 0"><a href="${escapeHtml(o.url)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#1c1b19;color:#fff;text-decoration:none">${escapeHtml(o.action)}</a></p>`,
      p(o.foot, 'color:#6b6862;font-size:14px'),
      '</div></body></html>',
    ].join('\n'),
  }
}

export const inviteEmail = (o: { url: string; invitedByName: string; workspaceName: string }): EmailContent =>
  compose({
    subject: `${o.invitedByName} invited you to ${o.workspaceName}`,
    lines: [`${o.invitedByName} invited you to join ${o.workspaceName} and build landing pages together in Pageflow.`],
    action: 'Join workspace',
    url: o.url,
    foot: 'This link is only for you. It works once and expires in 7 days. If you weren’t expecting it, ignore this email.',
  })

export const resetEmail = (o: { url: string; email: string }): EmailContent =>
  compose({
    subject: 'Choose a new Pageflow password',
    lines: [`Someone asked to reset the password for ${o.email}. If it was you, choose a new one.`],
    action: 'Choose a new password',
    url: o.url,
    foot: 'This link works once, for one hour. If it wasn’t you, ignore this email. Your password stays the same.',
  })
