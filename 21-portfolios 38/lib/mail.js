/* Sending mail, and what it looks like when it lands.

   One transport, shared by the project form, the portal and the admin page,
   so there is a single place that knows how mail leaves this site.

   The rest of this file is the shell every document is poured into. Writing
   for an inbox is not writing for a browser and the differences are not
   small:

     There is no stylesheet. Every rule is an inline style attribute, because
     Gmail's web client strips a <style> block in some views and Outlook on
     Windows renders through Word, which never had one.

     There is no Archivo. Gmail and Outlook both refuse @font-face, so the
     site's headings would silently become whatever the reader's client felt
     like. The stack here is Helvetica and Arial, sized and letterspaced to
     sit as close to the real thing as an inbox allows.

     There are no images. Almost every client blocks them until the reader
     asks, so a monogram at the top of an invoice arrives as a grey box with
     a cross in it. The wordmark here is text.

     The whole document is one light surface, on purpose. Dark mode in Gmail
     and Apple Mail rewrites colours it thinks are backgrounds, and it does
     that most destructively on a page that mixes light and dark panels: the
     paper goes dark, the ink stays dark, and a paragraph disappears. One
     surface inverts as a whole and stays readable either way.

   So: paper, ink and red, a red hairline, and tables. It reads as the site
   without pretending an inbox is a browser. */

import nodemailer from 'nodemailer';

export const INK = '#0A0807';
export const PAPER = '#F2EBE1';
export const RED = '#FF2244';
const DIM = '#6B625A';
const RULE = '#D8CEC0';

const FONT = "Helvetica Neue, Helvetica, Arial, sans-serif";

export const esc = (v) => String(v ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/* A mail header is one line, so anything going into one loses its newlines.
   Without this a name typed into a form becomes a way to send mail as
   somebody else. */
export const oneLine = (v) => String(v ?? '').replace(/[\r\n\0]/g, ' ').trim();

export const money = (n) => '£' + Number(n || 0).toLocaleString('en-GB');

export const mailReady = () =>
  Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);

/* Addresses are only ever accepted from somewhere that has already proved it
   should be trusted: your own admin password, or a portal code. This is the
   shape check, not the authorisation. */
export const looksLikeEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(oneLine(v)) && oneLine(v).length <= 254;

function transport() {
  return nodemailer.createTransport({
    // Overridable so this can be pointed at another mailbox later, or at a
    // local server during testing, without touching the code.
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT || 465),
    secure: process.env.SMTP_SECURE !== 'false',
    auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD },
  });
}

export const myAddress = () => process.env.GMAIL_USER || '';
export const myInbox = () => process.env.MAIL_TO || process.env.GMAIL_USER || '';

/* Gmail sends as the account that authenticated, whatever the from line
   says, so there is no domain alignment to get wrong here and deliverability
   is Gmail's own. */
export async function send({ to, replyTo, subject, text, html, attachments }) {
  if (!mailReady()) throw new Error('Mail is not configured');
  return transport().sendMail({
    from: `21 Portfolios <${myAddress()}>`,
    to,
    ...(replyTo ? { replyTo } : {}),
    subject: oneLine(subject),
    text,
    ...(html ? { html } : {}),
    ...(attachments && attachments.length ? { attachments } : {}),
  });
}

/* ---- the shell ---------------------------------------------------------- */

/* The first line the inbox shows next to the subject. Left out, clients
   scrape the top of the body, which here would be the wordmark. */
function preheader(text) {
  return `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${esc(text)}</div>`
       + `<div style="display:none;max-height:0;overflow:hidden;">${'&#847;&zwnj;&nbsp;'.repeat(40)}</div>`;
}

export function shell({ title, preview, body, footNote }) {
  return `<!doctype html>
<html lang="en" style="background:${PAPER};">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(title)}</title>
</head>
<body style="margin:0;padding:0;background:${PAPER};color:${INK};font-family:${FONT};-webkit-font-smoothing:antialiased;">
${preheader(preview || title)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PAPER};">
<tr><td align="center" style="padding:32px 16px 48px;">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;">

<tr><td style="padding-bottom:14px;">
  <span style="font-family:${FONT};font-size:15px;font-weight:bold;letter-spacing:0.14em;text-transform:uppercase;color:${INK};">21&nbsp;Portfolios</span>
</td></tr>
<tr><td style="border-top:2px solid ${RED};font-size:0;line-height:0;">&nbsp;</td></tr>

<tr><td style="padding-top:26px;">
${body}
</td></tr>

<tr><td style="padding-top:34px;border-top:1px solid ${RULE};">
  <p style="margin:18px 0 0;font-family:${FONT};font-size:12px;line-height:1.6;color:${DIM};">
    ${footNote ? esc(footNote) + '<br><br>' : ''}21 Portfolios, Scotland<br>
    ${myAddress() ? `<a href="mailto:${esc(myAddress())}" style="color:${DIM};">${esc(myAddress())}</a> &middot; ` : ''}<a href="https://21portfolios.uk" style="color:${DIM};">21portfolios.uk</a>
  </p>
</td></tr>

</table>
</td></tr>
</table>
</body>
</html>`;
}

/* ---- pieces ------------------------------------------------------------- */

export const h1 = (t) =>
  `<h1 style="margin:0 0 18px;font-family:${FONT};font-size:26px;line-height:1.15;font-weight:bold;letter-spacing:-0.01em;color:${INK};">${esc(t)}</h1>`;

export const h2 = (t) =>
  `<h2 style="margin:30px 0 10px;font-family:${FONT};font-size:12px;line-height:1.3;font-weight:bold;letter-spacing:0.12em;text-transform:uppercase;color:${RED};">${esc(t)}</h2>`;

/* Takes HTML rather than text, because several clauses carry emphasis inside
   the sentence. Callers escape what came from outside. */
export const p = (htmlText) =>
  `<p style="margin:0 0 13px;font-family:${FONT};font-size:15px;line-height:1.62;color:${INK};">${htmlText}</p>`;

export const lede = (htmlText) =>
  `<p style="margin:0 0 20px;font-family:${FONT};font-size:17px;line-height:1.55;color:${INK};">${htmlText}</p>`;

export const small = (htmlText) =>
  `<p style="margin:0 0 12px;font-family:${FONT};font-size:13px;line-height:1.6;color:${DIM};">${htmlText}</p>`;

export const strong = (t) => `<strong style="font-weight:bold;color:${INK};">${esc(t)}</strong>`;

/* A ruled table of label and value. The figures are the part of any of these
   documents somebody will actually come back to look at, so they get the
   weight rather than the prose around them. */
export function rows(pairs, opts = {}) {
  const body = pairs.filter(Boolean).map(([label, value, emphasis]) => `
    <tr>
      <td style="padding:11px 12px 11px 0;border-bottom:1px solid ${RULE};font-family:${FONT};font-size:13px;line-height:1.4;color:${DIM};vertical-align:top;">${esc(label)}</td>
      <td align="right" style="padding:11px 0;border-bottom:1px solid ${RULE};font-family:${FONT};font-size:${emphasis ? '17px' : '14px'};line-height:1.4;font-weight:${emphasis ? 'bold' : 'normal'};color:${emphasis === 'red' ? RED : INK};vertical-align:top;">${esc(value)}</td>
    </tr>`).join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:${opts.tight ? '0 0 14px' : '6px 0 22px'};border-top:1px solid ${RULE};">${body}</table>`;
}

/* The one panel in any of these. Kept to a tinted band rather than a dark
   block, so a client rewriting colours for dark mode has nothing to get
   wrong. */
export const panel = (htmlText) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0;">
    <tr><td style="padding:16px 18px;background:#EAE1D4;border-left:3px solid ${RED};font-family:${FONT};font-size:14px;line-height:1.6;color:${INK};">${htmlText}</td></tr>
  </table>`;

/* The plain text alternative is not a courtesy. It is what a screen reader
   on a text-only client reads, what a spam filter scores when the HTML looks
   suspicious, and what survives being forwarded through anything old. */
export function textRows(pairs) {
  const width = Math.max(...pairs.filter(Boolean).map(([l]) => String(l).length));
  return pairs.filter(Boolean).map(([l, v]) => `${String(l).padEnd(width)}  ${v}`).join('\n');
}
