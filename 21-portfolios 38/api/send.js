/* Mails the project brief.

   This runs on Vercel, signs in to the Gmail account the brief is going to,
   and sends it. Only two parties are involved and both are already ours: the
   host and the mailbox. Nothing is registered with anyone else.

   A browser cannot do this itself. It has no way to speak SMTP, and the
   password would be readable by anyone who opened View Source. Here the
   password lives in Vercel's environment variables, which are encrypted, kept
   out of the repository, and never sent to the browser.

   Set these in Vercel: Project, Settings, Environment Variables.
     GMAIL_USER          yahyadeeni1@gmail.com
     GMAIL_APP_PASSWORD  the 16 character app password from Google
     MAIL_TO             optional, defaults to GMAIL_USER

   The app password comes from the Google account itself, not a third party:
   turn on 2 Step Verification, then Google Account, Security, App passwords.
   It is not the account password and can be revoked on its own. */

import { send, mailReady, myInbox } from '../lib/mail.js';

/* A mail header is a single line, so any value going into one has its
   newlines stripped. Without this a contact form becomes an open relay that
   sends on someone else's behalf. */
const oneLine = (v) => String(v ?? '').replace(/[\r\n\0]/g, ' ').trim();

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return {};
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Use POST' });
  }

  const body = readBody(req);

  // Nothing human fills the off screen field. Answer as if it worked and send
  // nothing, so a bot learns no more from a rejection than from a success.
  if (oneLine(body.company)) return res.status(200).json({ ok: true });

  const name  = oneLine(body.name);
  const email = oneLine(body.email);
  const brief = String(body.brief ?? '').trim();

  if (!name || !brief) {
    return res.status(422).json({ ok: false, error: 'Missing name or brief' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(422).json({ ok: false, error: 'That email does not look right' });
  }

  if (!mailReady()) {
    console.error('GMAIL_USER or GMAIL_APP_PASSWORD is not set in the environment');
    return res.status(500).json({ ok: false, error: 'Mail is not configured' });
  }

  const or = (v, fallback) => (oneLine(v) !== '' ? oneLine(v) : fallback);
  const text = [
    `Name: ${name}`,
    `Email: ${email}`,
    `Current site: ${or(body.current_site, 'Not given')}`,
    `Budget: ${or(body.budget, 'Not specified')}`,
    `Project: ${or(body.project, 'Untitled')}`,
    '',
    'Brief:',
    brief,
    '',
    '--',
    'Sent from the 21 Portfolios project form',
  ].join('\n');

  try {
    await send({
      to: myInbox(),
      replyTo: `"${name.replace(/"/g, '')}" <${email}>`,
      subject: or(body.subject, 'New project brief'),
      text,
    });

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Could not send the brief:', err && err.message);
    return res.status(500).json({ ok: false, error: 'Could not send' });
  }
}
